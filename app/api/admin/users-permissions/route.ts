import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import {
  APP_ROLES,
  BOARD_PERMISSION_KEYS,
  baselineForRole,
  getEffectivePermissions,
  normalizeRole,
} from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { PERMISSION_CATALOG } from "@/lib/permissionCatalog";
import { parsePositiveInt } from "@/lib/security";
import {
  canDelegatedAdminAssignRole,
  isWorkspaceOwnerRow,
  requireAccessControlManager,
} from "@/lib/admin/accessAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const auth = await requireAccessControlManager();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const url = new URL(request.url);
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();
    const roleFilter = (url.searchParams.get("role") || "").trim().toLowerCase();
    const statusFilter = (url.searchParams.get("status") || "").trim().toLowerCase();
    const deptId = parsePositiveInt(url.searchParams.get("department_id"));
    const locId = parsePositiveInt(url.searchParams.get("location_id"));
    const groupId = parsePositiveInt(url.searchParams.get("group_id"));
    const rawLimit = Number(url.searchParams.get("limit"));
    const rawOffset = Number(url.searchParams.get("offset"));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.trunc(rawLimit)) : 100;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;

    // Gracefully support pre-0142 DBs during rollout
    let hasOrgSchema = true;
    try {
      await query("SELECT 1 FROM user_groups LIMIT 0");
    } catch (e: unknown) {
      if ((e as { code?: string })?.code === "42P01") hasOrgSchema = false;
      else throw e;
    }

    const params: unknown[] = [];
    const where: string[] = [`u.email <> 'recruitment-bot@aasthix.invalid'`];

    if (q) {
      params.push(`%${q}%`);
      where.push(`(LOWER(COALESCE(u.full_name, '')) LIKE $${params.length} OR LOWER(COALESCE(u.email, '')) LIKE $${params.length})`);
    }
    if (roleFilter) {
      params.push(roleFilter);
      where.push(`LOWER(COALESCE(u.role, 'user')) = $${params.length}`);
    }
    if (statusFilter === "active") where.push(`COALESCE(u.is_active, true) = true`);
    else if (statusFilter === "inactive") where.push(`COALESCE(u.is_active, true) = false`);

    if (hasOrgSchema) {
      if (deptId) {
        params.push(deptId);
        where.push(`u.department_id = $${params.length}`);
      }
      if (locId) {
        params.push(locId);
        where.push(`u.location_id = $${params.length}`);
      }
      if (groupId) {
        params.push(groupId);
        where.push(`EXISTS (SELECT 1 FROM user_group_members gm WHERE gm.user_id = u.id AND gm.group_id = $${params.length})`);
      }
    }

    const whereSql = `WHERE ${where.join(" AND ")}`;
    const countRes = await query(`SELECT COUNT(*)::int AS cnt FROM users u ${whereSql}`, params);
    const total = Number((countRes.rows[0] as { cnt?: number })?.cnt ?? 0);

    const pagedParams = [...params, limit, offset];
    const orgCols = hasOrgSchema
      ? `, u.department_id, d.name AS department_name, u.location_id, l.name AS location_name, u.business_unit_id,
           COALESCE((SELECT json_agg(json_build_object('id', g.id, 'name', g.name, 'slug', g.slug) ORDER BY g.name ASC)
                     FROM user_group_members gm JOIN user_groups g ON g.id = gm.group_id
                     WHERE gm.user_id = u.id), '[]'::json) AS groups`
      : "";
    const orgJoins = hasOrgSchema
      ? `LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN locations l ON l.id = u.location_id`
      : "";

    const usersRes = await query(
      `SELECT u.id, u.full_name, u.email, u.role, COALESCE(u.access_scope, 'own') AS access_scope,
              COALESCE(u.is_active, true) AS is_active, u.deactivated_at, u.temporary_password_expires_at
              ${orgCols}
       FROM users u
       ${orgJoins}
       ${whereSql}
       ORDER BY u.created_at DESC, u.id DESC
       LIMIT $${pagedParams.length - 1} OFFSET $${pagedParams.length}`,
      pagedParams,
    );

    const userIds = (usersRes.rows as Array<{ id: number }>).map((u) => Number(u.id));
    const explicitByUser = new Map<number, Map<string, boolean>>();
    const groupRolesByUser = new Map<number, string[]>();
    const customGrantsByUser = new Map<number, Set<string>>();
    if (userIds.length > 0) {
      const permsRes = await query(
        `SELECT user_id, permission_key, allowed FROM user_permissions
         WHERE user_id = ANY($1::bigint[]) AND permission_key = ANY($2::text[])`,
        [userIds, BOARD_PERMISSION_KEYS],
      );
      for (const p of permsRes.rows as Array<{ user_id: number; permission_key: string; allowed: boolean }>) {
        const uid = Number(p.user_id);
        if (!explicitByUser.has(uid)) explicitByUser.set(uid, new Map());
        explicitByUser.get(uid)!.set(p.permission_key, Boolean(p.allowed));
      }

      if (hasOrgSchema) {
        try {
          const grRes = await query(
            `SELECT gm.user_id, gr.role_key
             FROM user_group_members gm
             JOIN user_groups g ON g.id = gm.group_id AND g.is_active = TRUE
             JOIN user_group_roles gr ON gr.group_id = gm.group_id
             WHERE gm.user_id = ANY($1::bigint[])`,
            [userIds],
          );
          for (const r of grRes.rows as Array<{ user_id: number; role_key: string }>) {
            const uid = Number(r.user_id);
            if (!groupRolesByUser.has(uid)) groupRolesByUser.set(uid, []);
            groupRolesByUser.get(uid)!.push(r.role_key);
          }

          const allRoleKeys = new Set<string>();
          for (const u of usersRes.rows as Array<{ id: number; role: string }>) {
            allRoleKeys.add(normalizeRole(u.role));
            for (const rk of groupRolesByUser.get(Number(u.id)) ?? []) allRoleKeys.add(rk);
          }
          if (allRoleKeys.size > 0) {
            const crRes = await query(
              `SELECT rr.role_key, rp.permission_key
               FROM rbac_roles rr
               JOIN rbac_role_permissions rp ON rp.role_id = rr.id
               WHERE rr.is_active = TRUE AND rp.allowed = TRUE AND rr.role_key = ANY($1::text[])`,
              [[...allRoleKeys]],
            );
            const grantsByRoleKey = new Map<string, Set<string>>();
            for (const r of crRes.rows as Array<{ role_key: string; permission_key: string }>) {
              if (!grantsByRoleKey.has(r.role_key)) grantsByRoleKey.set(r.role_key, new Set());
              grantsByRoleKey.get(r.role_key)!.add(r.permission_key);
            }
            for (const u of usersRes.rows as Array<{ id: number; role: string }>) {
              const uid = Number(u.id);
              const set = new Set<string>();
              const keys = [normalizeRole(u.role), ...(groupRolesByUser.get(uid) ?? [])];
              for (const k of keys) {
                for (const p of grantsByRoleKey.get(k) ?? []) set.add(p);
              }
              customGrantsByUser.set(uid, set);
            }
          }
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code;
          if (code !== "42P01" && code !== "42703") throw err;
        }
      }
    }

    const users = (
      usersRes.rows as Array<{ id: number; full_name: string; email: string; role: string }>
    ).map((u) => {
      const uid = Number(u.id);
      const explicit = explicitByUser.get(uid) ?? new Map<string, boolean>();
      const groupRoles = groupRolesByUser.get(uid) ?? [];
      const customGrants = customGrantsByUser.get(uid) ?? new Set<string>();
      const role = isWorkspaceOwnerRow(u) ? "workspace_owner" : normalizeRole(u.role);
      const permissions = getEffectivePermissions(role, explicit, groupRoles, customGrants);
      const baseline = baselineForRole(role);
      const explicitPermissions = Object.fromEntries(explicit);
      const permissionSources = Object.fromEntries(
        BOARD_PERMISSION_KEYS.map((key) => {
          if (role === "workspace_owner") return [key, "owner"];
          if (explicit.has(key)) return [key, "override"];
          const fromGroup =
            groupRoles.some((gr) => Boolean(baselineForRole(normalizeRole(gr))[key])) ||
            (customGrants.has(key) && !baseline[key]);
          if (fromGroup && !baseline[key]) return [key, "group"];
          return [key, "role_template"];
        }),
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

    let migrationSummary: Record<string, number> | null = null;
    if (hasOrgSchema) {
      const sumRes = await query(`
        SELECT
          COUNT(*)::int AS total_users,
          COUNT(*) FILTER (WHERE COALESCE(is_active, true) = true)::int AS active_users,
          COUNT(*) FILTER (WHERE department_id IS NOT NULL)::int AS with_department,
          COUNT(*) FILTER (WHERE location_id IS NOT NULL)::int AS with_location,
          COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_group_members gm WHERE gm.user_id = users.id))::int AS with_groups
        FROM users
        WHERE email <> 'recruitment-bot@aasthix.invalid'
      `);
      migrationSummary = sumRes.rows[0] as Record<string, number>;
    }

    return NextResponse.json(
      {
        users,
        total,
        limit,
        offset,
        has_org_schema: hasOrgSchema,
        migration_summary: migrationSummary,
        permission_keys: BOARD_PERMISSION_KEYS,
        permission_catalog: PERMISSION_CATALOG,
        roles: APP_ROLES,
      },
      { headers: { ...NO_STORE_HEADERS, "X-Total-Count": String(total) } },
    );
  } catch (error) {
    console.error("Error fetching user permissions", error);
    return NextResponse.json({ error: "Failed to fetch user permissions" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requireAccessControlManager();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const body = (await request.json().catch(() => null)) as {
      user_id?: unknown;
      role?: string;
      permissions?: Record<string, boolean>;
      access_scope?: "own" | "team" | "all";
      department_id?: number | null;
      location_id?: number | null;
      business_unit_id?: number | null;
      is_active?: boolean;
      revoke_sessions?: boolean;
    } | null;

    const uid = parsePositiveInt(body?.user_id);
    if (!uid) {
      return NextResponse.json({ error: "Valid user_id is required" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const { role, permissions, access_scope, department_id, location_id, business_unit_id, is_active, revoke_sessions } = body || {};
    const auditEntries: Array<{ action: string; metadata: Record<string, unknown> }> = [];

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const targetRes = await client.query(
        `SELECT id, role, email, COALESCE(access_scope, 'own') AS access_scope, COALESCE(is_active, true) AS is_active
         FROM users WHERE id = $1 FOR UPDATE`,
        [uid],
      );
      if (!targetRes.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "User not found" }, { status: 404, headers: NO_STORE_HEADERS });
      }
      const target = targetRes.rows[0] as { role: string; email: string; access_scope: string; is_active: boolean };
      const targetIsOwner = isWorkspaceOwnerRow(target);
      const targetIsAdmin = normalizeRole(target.role) === "admin";

      if (!auth.isOwner && (targetIsOwner || targetIsAdmin)) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "Only the workspace owner can modify administrator or owner accounts" },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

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
        if (!canDelegatedAdminAssignRole(auth.isOwner, r)) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "Only the workspace owner can assign admin or owner roles" },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
        if (targetIsOwner && r !== "workspace_owner") {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The workspace owner cannot be demoted" }, { status: 409, headers: NO_STORE_HEADERS });
        }
        await client.query(`UPDATE users SET role = $2 WHERE id = $1`, [uid, r]);
        shouldRevokeAccess = true;
        auditEntries.push({
          action: "rbac.role_updated",
          metadata: { target_user_id: uid, old_role: target.role, new_role: r },
        });
      }

      if (access_scope !== undefined) {
        if (!["own", "team", "all"].includes(access_scope)) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Invalid access scope" }, { status: 400, headers: NO_STORE_HEADERS });
        }
        await client.query(`UPDATE users SET access_scope = $2 WHERE id = $1`, [uid, access_scope]);
        shouldRevokeAccess = true;
        auditEntries.push({
          action: "rbac.scope_updated",
          metadata: { target_user_id: uid, old_scope: target.access_scope, new_scope: access_scope },
        });
      }

      if (department_id !== undefined) {
        const val = department_id === null ? null : parsePositiveInt(department_id);
        await client.query(`UPDATE users SET department_id = $2 WHERE id = $1`, [uid, val]);
        auditEntries.push({ action: "rbac.department_updated", metadata: { target_user_id: uid, department_id: val } });
      }
      if (location_id !== undefined) {
        const val = location_id === null ? null : parsePositiveInt(location_id);
        await client.query(`UPDATE users SET location_id = $2 WHERE id = $1`, [uid, val]);
        auditEntries.push({ action: "rbac.location_updated", metadata: { target_user_id: uid, location_id: val } });
      }
      if (business_unit_id !== undefined) {
        const val = business_unit_id === null ? null : parsePositiveInt(business_unit_id);
        await client.query(`UPDATE users SET business_unit_id = $2 WHERE id = $1`, [uid, val]);
        auditEntries.push({ action: "rbac.business_unit_updated", metadata: { target_user_id: uid, business_unit_id: val } });
      }

      if (is_active !== undefined) {
        const active = Boolean(is_active);
        await client.query(
          `UPDATE users SET is_active = $2, deactivated_at = CASE WHEN $2 THEN NULL ELSE NOW() END WHERE id = $1`,
          [uid, active],
        );
        if (!active) shouldRevokeAccess = true;
        auditEntries.push({
          action: active ? "rbac.user_reactivated" : "rbac.user_deactivated",
          metadata: { target_user_id: uid, old_active: target.is_active, new_active: active },
        });
      }

      if (permissions && typeof permissions === "object" && !Array.isArray(permissions)) {
        const keys = Object.keys(permissions).filter((k) =>
          BOARD_PERMISSION_KEYS.includes(k as (typeof BOARD_PERMISSION_KEYS)[number]),
        );
        if (!auth.isOwner && uid === auth.access.user_id && keys.some((k) => permissions[k] === true)) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "You cannot grant additional permissions to your own account." },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
        if (
          !auth.isOwner &&
          keys.some(
            (k) =>
              permissions[k] === true &&
              (k === "access_control.manage" ||
                k === "finance.restore" ||
                auth.access.permissions[k] !== true),
          )
        ) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "Only the workspace owner can grant owner-only permissions or permissions you do not hold." },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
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
          auditEntries.push({
            action: "rbac.permissions_updated",
            metadata: { target_user_id: uid, changes: Object.fromEntries(keys.map((k) => [k, Boolean(permissions[k])])) },
          });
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
