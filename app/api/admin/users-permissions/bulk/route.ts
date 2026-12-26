import { NextResponse } from "next/server";
import { z } from "zod";
import { pool } from "@/lib/db";
import { APP_ROLES, normalizeRole } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import {
  canDelegatedAdminAssignRole,
  isWorkspaceOwnerRow,
  requireAccessControlManager,
} from "@/lib/admin/accessAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const bulkSchema = z.object({
  user_ids: z.array(z.coerce.number().int().positive()).min(1).max(200),
  action: z.enum([
    "set_role",
    "set_scope",
    "set_department",
    "set_location",
    "add_to_group",
    "remove_from_group",
    "deactivate",
    "reactivate",
  ]),
  value: z.union([z.string(), z.number(), z.null()]).optional(),
});

export async function POST(request: Request) {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const parsed = bulkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid bulk action payload" }, { status: 400, headers: NO_STORE });
  }
  const { action, value } = parsed.data;
  const userIds = [...new Set(parsed.data.user_ids)];

  if (action === "set_role") {
    const nextRole = String(value || "").toLowerCase();
    if (!(APP_ROLES as readonly string[]).includes(nextRole) || nextRole === "workspace_owner") {
      return NextResponse.json({ error: "Select a valid non-owner role." }, { status: 400, headers: NO_STORE });
    }
    if (!canDelegatedAdminAssignRole(auth.isOwner, nextRole)) {
      return NextResponse.json({ error: "Only the workspace owner can bulk-assign admin roles." }, { status: 403, headers: NO_STORE });
    }
  }
  if (action === "set_scope" && !["own", "team", "all"].includes(String(value || "").toLowerCase())) {
    return NextResponse.json({ error: "Scope must be own, team, or all." }, { status: 400, headers: NO_STORE });
  }

  const client = await pool.connect();
  const updated: number[] = [];
  const skipped: Array<{ id: number; reason: string }> = [];

  try {
    await client.query("BEGIN");

    if (action === "add_to_group" || action === "remove_from_group") {
      const groupId = Number(value);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Select a valid group." }, { status: 400, headers: NO_STORE });
      }
      if (!auth.isOwner) {
        const grpRoles = await client.query(
          `SELECT role_key FROM user_group_roles WHERE group_id = $1`,
          [groupId],
        );
        const privileged = (grpRoles.rows as Array<{ role_key: string }>).some((r) =>
          ["workspace_owner", "owner", "admin", "administrator"].includes(String(r.role_key).toLowerCase()),
        );
        if (privileged) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "Only the workspace owner can modify Admin or Owner group membership." },
            { status: 403, headers: NO_STORE },
          );
        }
      }
    }
    const targetRes = await client.query(
      `SELECT id, email, role FROM users WHERE id = ANY($1::bigint[]) FOR UPDATE`,
      [userIds],
    );

    const targetMap = new Map<number, { id: number; email: string; role: string }>();
    for (const r of targetRes.rows as Array<{ id: number; email: string; role: string }>) {
      targetMap.set(Number(r.id), r);
    }

    for (const id of userIds) {
      const target = targetMap.get(id);
      if (!target) {
        skipped.push({ id, reason: "not found" });
        continue;
      }
      const isOwner = isWorkspaceOwnerRow(target);
      const isAdmin = normalizeRole(target.role) === "admin";
      if (isOwner && ["set_role", "deactivate"].includes(action)) {
        skipped.push({ id, reason: "owner protected" });
        continue;
      }
      if (!auth.isOwner && (isOwner || isAdmin)) {
        skipped.push({ id, reason: "owner required" });
        continue;
      }
      if (action === "deactivate" && id === auth.access.user_id) {
        skipped.push({ id, reason: "cannot deactivate self" });
        continue;
      }

      if (action === "set_role") {
        await client.query(
          `UPDATE users SET role = $2, token_version = COALESCE(token_version, 1) + 1 WHERE id = $1`,
          [id, String(value).toLowerCase()],
        );
        await client.query(`DELETE FROM personal_access_tokens WHERE user_id = $1`, [id]).catch(() => {});
      } else if (action === "set_scope") {
        await client.query(
          `UPDATE users SET access_scope = $2, token_version = COALESCE(token_version, 1) + 1 WHERE id = $1`,
          [id, String(value).toLowerCase()],
        );
      } else if (action === "set_department") {
        const deptId = value === null || value === "" ? null : Number(value);
        await client.query(`UPDATE users SET department_id = $2 WHERE id = $1`, [id, Number.isFinite(deptId) ? deptId : null]);
      } else if (action === "set_location") {
        const locId = value === null || value === "" ? null : Number(value);
        await client.query(`UPDATE users SET location_id = $2 WHERE id = $1`, [id, Number.isFinite(locId) ? locId : null]);
      } else if (action === "add_to_group") {
        const groupId = Number(value);
        if (!Number.isInteger(groupId) || groupId <= 0) {
          skipped.push({ id, reason: "invalid group" });
          continue;
        }
        await client.query(
          `INSERT INTO user_group_members (group_id, user_id, added_by_user_id)
           VALUES ($1, $2, $3) ON CONFLICT (group_id, user_id) DO NOTHING`,
          [groupId, id, auth.access.user_id],
        );
      } else if (action === "remove_from_group") {
        const groupId = Number(value);
        if (!Number.isInteger(groupId) || groupId <= 0) {
          skipped.push({ id, reason: "invalid group" });
          continue;
        }
        await client.query(`DELETE FROM user_group_members WHERE group_id = $1 AND user_id = $2`, [groupId, id]);
      } else if (action === "deactivate") {
        await client.query(
          `UPDATE users SET is_active = FALSE, deactivated_at = NOW(), token_version = COALESCE(token_version, 1) + 1 WHERE id = $1`,
          [id],
        );
        await client.query(`DELETE FROM personal_access_tokens WHERE user_id = $1`, [id]).catch(() => {});
      } else if (action === "reactivate") {
        await client.query(`UPDATE users SET is_active = TRUE, deactivated_at = NULL WHERE id = $1`, [id]);
      }
      updated.push(id);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("POST /api/admin/users-permissions/bulk error", err);
    return NextResponse.json({ error: "Bulk update failed" }, { status: 500, headers: NO_STORE });
  } finally {
    client.release();
  }

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: `rbac.bulk_${action}`,
    metadata: { updated_count: updated.length, skipped_count: skipped.length, value: value ?? null },
  }).catch(() => {});

  return NextResponse.json({ ok: true, updated_count: updated.length, updated, skipped }, { headers: NO_STORE });
}
