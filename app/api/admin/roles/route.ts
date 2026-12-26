import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { BOARD_PERMISSION_KEYS, baselineForRole } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { requireAccessControlManager } from "@/lib/admin/accessAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const createRoleSchema = z.object({
  display_name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional().nullable(),
  permission_keys: z.array(z.string()).default([]),
});

export async function GET() {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  try {
    const res = await query(`
      SELECT r.id, r.role_key, r.display_name, r.description, r.is_system, r.is_active,
             COALESCE((SELECT json_agg(rp.permission_key ORDER BY rp.permission_key ASC)
                       FROM rbac_role_permissions rp WHERE rp.role_id = r.id AND rp.allowed = TRUE), '[]'::json) AS custom_permissions
      FROM rbac_roles r
      WHERE r.is_active = TRUE
      ORDER BY r.is_system DESC, r.display_name ASC
    `);
    const roles = (res.rows as Array<{ role_key: string; is_system: boolean; custom_permissions: string[] }>).map((r) => ({
      ...r,
      effective_permissions: r.is_system
        ? Object.entries(baselineForRole(r.role_key)).filter(([, v]) => v).map(([k]) => k)
        : r.custom_permissions,
    }));
    return NextResponse.json({ roles }, { headers: NO_STORE });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") {
      return NextResponse.json({ roles: [], migration_required: true }, { headers: NO_STORE });
    }
    console.error("GET /api/admin/roles error", err);
    return NextResponse.json({ error: "Failed to load roles" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const parsed = createRoleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid role payload" }, { status: 400, headers: NO_STORE });
  }
  const { display_name, description, permission_keys } = parsed.data;
  const roleKey = `custom_${display_name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 36)}`;
  const validKeys = [...new Set(permission_keys)].filter(
    (k) =>
      BOARD_PERMISSION_KEYS.includes(k as (typeof BOARD_PERMISSION_KEYS)[number]) &&
      (auth.isOwner ||
        (k !== "access_control.manage" &&
          k !== "finance.restore" &&
          auth.access.permissions[k] === true)),
  );

  const res = await query(
    `INSERT INTO rbac_roles (role_key, display_name, description, is_system, created_by_user_id)
     VALUES ($1, $2, $3, FALSE, $4) ON CONFLICT (role_key) DO NOTHING RETURNING *`,
    [roleKey, display_name, description || null, auth.access.user_id],
  );
  if (res.rowCount === 0) {
    return NextResponse.json({ error: "A role with this name already exists." }, { status: 409, headers: NO_STORE });
  }
  const role = res.rows[0] as { id: number };
  for (const key of validKeys) {
    await query(
      `INSERT INTO rbac_role_permissions (role_id, permission_key, allowed) VALUES ($1, $2, TRUE) ON CONFLICT DO NOTHING`,
      [role.id, key],
    );
  }
  await writeAuditLog({ actorUserId: auth.access.user_id, action: "rbac.custom_role_created", metadata: { role_key: roleKey, count: validKeys.length } }).catch(() => {});
  return NextResponse.json({ ok: true, role: { ...role, custom_permissions: validKeys } }, { status: 201, headers: NO_STORE });
}
