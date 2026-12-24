import { query } from "@/lib/db";

export async function hasJobTeamTable(): Promise<boolean> {
  try {
    await query(`SELECT 1 FROM job_team LIMIT 0`, []);
    return true;
  } catch {
    return false;
  }
}

export function activeUserPredicateSql(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return `COALESCE(${prefix}is_active, TRUE) = TRUE AND COALESCE(${prefix}employment_status, 'active') = 'active'`;
}

export async function isActiveAssignableUser(userId: number): Promise<boolean> {
  if (!Number.isFinite(userId) || userId <= 0) return false;
  try {
    const res = await query(
      `SELECT 1 FROM users WHERE id = $1 AND ${activeUserPredicateSql()} LIMIT 1`,
      [userId]
    );
    return res.rowCount > 0;
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== "42703") throw error;
    const fallback = await query(`SELECT 1 FROM users WHERE id = $1 LIMIT 1`, [userId]);
    return fallback.rowCount > 0;
  }
}

export function applicationAccessPredicate(alias: string, userParam: string, hasTeam: boolean): string {
  const teamClause = hasTeam
    ? `OR EXISTS (SELECT 1 FROM job_team scope_jt WHERE scope_jt.job_id = ${alias}.job_id AND scope_jt.user_id = ${userParam}::bigint)`
    : "";
  return `(
    ${userParam}::bigint IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM users scope_user
      WHERE scope_user.id = ${userParam}::bigint
        AND (
          lower(scope_user.role) IN ('workspace_owner', 'owner')
          OR COALESCE(scope_user.access_scope, 'own') = 'all'
          OR ${alias}.created_by_user_id = ${userParam}::bigint
          OR ${alias}.assigned_recruiter_user_id = ${userParam}::bigint
          ${teamClause}
        )
    )
  )`;
}
