import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import {
  APP_ROLES,
  BOARD_PERMISSION_KEYS,
  baselineForRole,
  getEffectivePermissions,
  normalizeRole,
  requireWorkspaceOwner,
} from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { PERMISSION_CATALOG } from "@/lib/permissionCatalog";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function isWorkspaceOwnerRow(user: { role: string; email: string }): boolean {
  const configured = process.env.WORKSPACE_OWNER_EMAIL?.trim().toLowerCase();
  if (configured && user.email.trim().toLowerCase() === configured) return true;
  return normalizeRole(user.role) === "workspace_owner";
}

export async function GET() {
  try {
    const auth = await requireWorkspaceOwner();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const usersRes = await query(
      `SELECT id, full_name, email, role, COALESCE(access_scope, 'own') AS access_scope,
              COALESCE(is_active, true) AS is_active, deactivated_at, temporary_password_expires_at
       FROM users WHERE email<>'recruitment-bot@aasthix.invalid' ORDER BY created_at ASC, id ASC`,
    );
    const permsRes = await query(
      `SELECT user_id, permission_key, allowed FROM user_permissions
       WHERE permission_key = ANY($1::text[])`,
      [BOARD_PERMISSION_KEYS],
    );

    const explicitByUser = new Map<number, Map<string, boolean>>();
    for (const p of permsRes.rows as Array<{ user_id: number; permission_key: string; allowed: boolean }>) {
      const uid = Number(p.user_id);
      if (!explicitByUser.has(uid)) explicitByUser.set(uid, new Map());
      explicitByUser.get(uid)!.set(p.permission_key, Boolean(p.allowed));
    }

    const users = (
      usersRes.rows as Array<{ id: number; full_name: string; email: string; role: string }>
    ).map((u) => {
      const explicit = explicitByUser.get(u.id) ?? new Map<string, boolean>();
      const role = isWorkspaceOwnerRow(u) ? "workspace_owner" : normalizeRole(u.role);
      const permissions = getEffectivePermissions(role, explicit);
      const baseline = baselineForRole(role);
      const explicitPermissions = Object.fromEntries(explicit);
      const permissionSources = Object.fromEntries(
        BOARD_PERMISSION_KEYS.map((key) => [
          key,
          role === "workspace_owner" ? "owner" : explicit.has(key) ? "override" : "role_template",
        ]),
      );
      return {
        ...u,
        role,
        permissions,
        explicit_permissions: explicitPermissions,
        baseline_permissions: baseline,
        permission_sources: permissionSources,
      };
    });

    return NextResponse.json(
      { users, permission_keys: BOARD_PERMISSION_KEYS, permission_catalog: PERMISSION_CATALOG, roles: APP_ROLES },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("Error fetching user permissions", error);
    return NextResponse.json({ error: "Failed to fetch user permissions" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requireWorkspaceOwner();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const body = (await request.json().catch(() => null)) as {
      user_id?: unknown;
      role?: string;
      permissions?: Record<string, boolean>;
      access_scope?: "own" | "team" | "all";
      is_active?: boolean;
      revoke_sessions?: boolean;
    } | null;

    const uid = parsePositiveInt(body?.user_id);
    if (!uid) {
      return NextResponse.json({ error: "Valid user_id is required" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const { role, permissions, access_scope, is_active, revoke_sessions } = body || {};
    const auditEntries: Array<{ action: string; metadata: Record<string, unknown> }> = [];

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const targetRes = await client.query(
        `SELECT id, role, email, COALESCE(is_active, true) AS is_active FROM users WHERE id = $1 FOR UPDATE`,
        [uid],
      );
      if (!targetRes.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "User not found" }, { status: 404, headers: NO_STORE_HEADERS });
      }
      const target = targetRes.rows[0] as { role: string; email: string; is_active: boolean };
      const targetIsOwner = isWorkspaceOwnerRow(target);

      if (is_active === false && (uid === auth.access.user_id || targetIsOwner)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Workspace owner accounts cannot be deactivated" }, { status: 409, headers: NO_STORE_HEADERS });
      }

      let shouldRevokeAccess = Boolean(revoke_sessions);

      if (role !== undefined) {
        const r = String(role).toLowerCase();
        if (!(APP_ROLES as readonly string[]).includes(r)) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: `role must be one of: ${APP_ROLES.join(", ")}` }, { status: 400, headers: NO_STORE_HEADERS });
        }
        if (r === "workspace_owner" && uid !== auth.access.user_id) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "Use the protected owner-transfer workflow to assign workspace ownership" },
            { status: 409, headers: NO_STORE_HEADERS },
          );
        }
        if (targetIsOwner && r !== "workspace_owner") {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The workspace owner cannot be demoted" }, { status: 409, headers: NO_STORE_HEADERS });
        }
        await client.query(`UPDATE users SET role = $2 WHERE id = $1`, [uid, r]);
        shouldRevokeAccess = true;
        auditEntries.push({ action: "rbac.role_updated", metadata: { target_user_id: uid, role: r } });
      }

      if (access_scope !== undefined) {
        if (!["own", "team", "all"].includes(access_scope)) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Invalid access scope" }, { status: 400, headers: NO_STORE_HEADERS });
        }
        await client.query(`UPDATE users SET access_scope = $2 WHERE id = $1`, [uid, access_scope]);
        shouldRevokeAccess = true;
        auditEntries.push({ action: "rbac.scope_updated", metadata: { target_user_id: uid, access_scope } });
      }

      if (is_active !== undefined) {
        const active = Boolean(is_active);
        await client.query(
          `UPDATE users SET is_active = $2, deactivated_at = CASE WHEN $2 THEN NULL ELSE NOW() END WHERE id = $1`,
          [uid, active],
        );
        if (!active) shouldRevokeAccess = true;
        auditEntries.push({ action: active ? "rbac.user_reactivated" : "rbac.user_deactivated", metadata: { target_user_id: uid } });
      }

      if (permissions && typeof permissions === "object" && !Array.isArray(permissions)) {
        const keys = Object.keys(permissions).filter((k) =>
          BOARD_PERMISSION_KEYS.includes(k as (typeof BOARD_PERMISSION_KEYS)[number]),
        );
        for (const key of keys) {
          await client.query(
            `INSERT INTO user_permissions (user_id, permission_key, allowed)
             VALUES ($1, $2, $3)
             ON CONFLICT (user_id, permission_key)
             DO UPDATE SET allowed = EXCLUDED.allowed, updated_at = NOW()`,
            [uid, key, Boolean(permissions[key])],
          );
        }
        if (keys.length) {
          shouldRevokeAccess = true;
          auditEntries.push({ action: "rbac.permissions_updated", metadata: { target_user_id: uid, keys } });
        }
      }

      if (shouldRevokeAccess) {
        await client.query(`UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = $1`, [uid]);
        await client.query(`DELETE FROM personal_access_tokens WHERE user_id = $1`, [uid]).catch(() => {});
        if (revoke_sessions) {
          auditEntries.push({ action: "rbac.sessions_revoked", metadata: { target_user_id: uid } });
        }
      }

      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    for (const entry of auditEntries) {
      await writeAuditLog({ actorUserId: auth.access.user_id, action: entry.action, metadata: entry.metadata }).catch(() => {});
    }

    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Error updating user permissions", error);
    return NextResponse.json({ error: "Failed to update user permissions" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
