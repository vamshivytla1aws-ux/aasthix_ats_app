import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { APP_ROLES } from "@/lib/rbacConstants";
import { writeAuditLog } from "@/lib/auditLog";
import { canDelegatedAdminAssignRole, requireAccessControlManager } from "@/lib/admin/accessAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const createGroupSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(300).optional().nullable(),
  role_keys: z.array(z.string().trim()).max(5).default([]),
  department_id: z.coerce.number().int().positive().optional().nullable(),
  location_id: z.coerce.number().int().positive().optional().nullable(),
});

const patchGroupSchema = z.object({
  group_id: z.coerce.number().int().positive(),
  role_keys: z.array(z.string().trim()).max(5).optional(),
  add_user_ids: z.array(z.coerce.number().int().positive()).max(200).optional(),
  remove_user_ids: z.array(z.coerce.number().int().positive()).max(200).optional(),
});

function toSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || `group_${Date.now()}`;
}

async function validateRoleBindingsForActor(
  roleKeys: string[],
  auth: { isOwner: boolean; access: { permissions: Record<string, boolean> } }
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const rk of roleKeys) {
    const isBuiltIn = (APP_ROLES as readonly string[]).includes(rk);
    if (isBuiltIn) {
      if (!canDelegatedAdminAssignRole(auth.isOwner, rk)) {
        return { ok: false, error: `Not allowed to bind role '${rk}' to a group.` };
      }
      continue;
    }
    const customRes = await query(
      `SELECT r.id, r.is_active,
              COALESCE(
                (SELECT array_agg(rp.permission_key)
                 FROM rbac_role_permissions rp
                 WHERE rp.role_id = r.id AND rp.allowed = TRUE),
                ARRAY[]::text[]
              ) AS granted_keys
       FROM rbac_roles r
       WHERE r.role_key = $1
       LIMIT 1`,
      [rk]
    );
    if (customRes.rowCount === 0 || !(customRes.rows[0] as { is_active: boolean }).is_active) {
      return { ok: false, error: `Unknown or inactive role '${rk}'.` };
    }
    if (!auth.isOwner) {
      const granted = ((customRes.rows[0] as { granted_keys?: string[] }).granted_keys || []) as string[];
      for (const pk of granted) {
        const sensitive =
          pk.startsWith("finance.") ||
          pk.startsWith("payroll.") ||
          pk === "salary.manage" ||
          pk === "settings.manage" ||
          pk === "access_control.manage" ||
          pk === "audit.view";
        if (sensitive && !auth.access.permissions[pk]) {
          return { ok: false, error: `Cannot bind custom role '${rk}': grants '${pk}' outside your permissions.` };
        }
      }
    }
  }
  return { ok: true };
}

export async function GET() {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  try {
    const res = await query(`
      SELECT g.id, g.slug, g.name, g.description, g.is_system, g.is_active,
             g.department_id, d.name AS department_name,
             g.location_id, l.name AS location_name,
             (SELECT COUNT(*)::int FROM user_group_members gm WHERE gm.group_id = g.id) AS member_count,
             COALESCE((SELECT json_agg(gr.role_key ORDER BY gr.role_key ASC)
                       FROM user_group_roles gr WHERE gr.group_id = g.id), '[]'::json) AS role_keys
      FROM user_groups g
      LEFT JOIN departments d ON d.id = g.department_id
      LEFT JOIN locations l ON l.id = g.location_id
      WHERE g.is_active = TRUE
      ORDER BY g.is_system DESC, g.name ASC
    `);
    return NextResponse.json({ groups: res.rows }, { headers: NO_STORE });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") {
      return NextResponse.json({ groups: [], migration_required: true }, { headers: NO_STORE });
    }
    console.error("GET /api/admin/groups error", err);
    return NextResponse.json({ error: "Failed to load user groups" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const parsed = createGroupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid group payload" }, { status: 400, headers: NO_STORE });
  }
  const { name, description, role_keys, department_id, location_id } = parsed.data;

  const bindingCheck = await validateRoleBindingsForActor(role_keys, auth);
  if (!bindingCheck.ok) {
    return NextResponse.json({ error: bindingCheck.error }, { status: 403, headers: NO_STORE });
  }

  const slug = `${toSlug(name)}_${Date.now().toString(36).slice(-3)}`;
  const res = await query(
    `INSERT INTO user_groups (slug, name, description, department_id, location_id, is_system, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, FALSE, $6) RETURNING *`,
    [slug, name, description || null, department_id ?? null, location_id ?? null, auth.access.user_id],
  );
  const group = res.rows[0] as { id: number };
  for (const rk of [...new Set(role_keys)]) {
    await query(
      `INSERT INTO user_group_roles (group_id, role_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [group.id, rk],
    );
  }
  await writeAuditLog({ actorUserId: auth.access.user_id, action: "rbac.group_created", metadata: { group_id: group.id, name, role_keys } }).catch(() => {});
  return NextResponse.json({ ok: true, group }, { status: 201, headers: NO_STORE });
}

export async function PATCH(request: Request) {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const parsed = patchGroupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid group update payload" }, { status: 400, headers: NO_STORE });
  }
  const { group_id, role_keys, add_user_ids, remove_user_ids } = parsed.data;

  if (role_keys) {
    const bindingCheck = await validateRoleBindingsForActor(role_keys, auth);
    if (!bindingCheck.ok) {
      return NextResponse.json({ error: bindingCheck.error }, { status: 403, headers: NO_STORE });
    }
  }

  const grpRes = await query(
    `SELECT g.id, g.is_system,
            COALESCE((SELECT array_agg(gr.role_key) FROM user_group_roles gr WHERE gr.group_id = g.id), ARRAY[]::text[]) AS role_keys
     FROM user_groups g
     WHERE g.id = $1
     LIMIT 1`,
    [group_id],
  );
  if (grpRes.rowCount === 0) {
    return NextResponse.json({ error: "Group not found." }, { status: 404, headers: NO_STORE });
  }
  const existingGroup = grpRes.rows[0] as { id: number; is_system: boolean; role_keys: string[] };
  const hasPrivilegedRole = (existingGroup.role_keys || []).some((rk) =>
    ["workspace_owner", "owner", "admin", "administrator"].includes(String(rk).toLowerCase()),
  );
  if (!auth.isOwner && hasPrivilegedRole) {
    return NextResponse.json(
      { error: "Only the workspace owner can modify membership or roles of Admin or Owner groups." },
      { status: 403, headers: NO_STORE },
    );
  }
  if (existingGroup.is_system && role_keys && role_keys.length === 0) {
    return NextResponse.json(
      { error: "System groups cannot have their role bindings cleared." },
      { status: 409, headers: NO_STORE },
    );
  }

  if (role_keys) {
    await query(`DELETE FROM user_group_roles WHERE group_id = $1`, [group_id]);
    for (const rk of [...new Set(role_keys)]) {
      await query(`INSERT INTO user_group_roles (group_id, role_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [group_id, rk]);
    }
  }
  if (add_user_ids?.length) {
    for (const uid of [...new Set(add_user_ids)]) {
      await query(
        `INSERT INTO user_group_members (group_id, user_id, added_by_user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [group_id, uid, auth.access.user_id],
      );
    }
  }
  if (remove_user_ids?.length) {
    await query(`DELETE FROM user_group_members WHERE group_id = $1 AND user_id = ANY($2::bigint[])`, [group_id, remove_user_ids]);
  }

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "rbac.group_updated",
    metadata: { group_id, role_keys, add_user_ids, remove_user_ids },
  }).catch(() => {});
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
