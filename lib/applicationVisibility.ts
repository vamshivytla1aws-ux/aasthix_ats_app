import { query } from "@/lib/db";

let jobTeamTableCache: { value: boolean; expiresAt: number } | null = null;
const JOB_TEAM_TRUE_TTL_MS = 60_000;
const JOB_TEAM_MISSING_TTL_MS = 15_000;

export async function hasJobTeamTable(): Promise<boolean> {
  const now = Date.now();
  if (jobTeamTableCache && now < jobTeamTableCache.expiresAt) {
    return jobTeamTableCache.value;
  }
  try {
    await query(`SELECT 1 FROM job_team LIMIT 0`, []);
    jobTeamTableCache = { value: true, expiresAt: now + JOB_TEAM_TRUE_TTL_MS };
    return true;
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P01") {
      jobTeamTableCache = { value: false, expiresAt: now + JOB_TEAM_MISSING_TTL_MS };
    } else {
      console.error("hasJobTeamTable check failed", error);
    }
    return false;
  }
}

export function activeUserPredicateSql(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return `COALESCE(${prefix}is_active, TRUE) = TRUE AND LOWER(COALESCE(${prefix}employment_status, 'active')) = 'active'`;
}

export async function isActiveAssignableUser(userId: number): Promise<boolean> {
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return false;
  try {
    const res = await query(
      `SELECT 1 FROM users WHERE id = $1 AND ${activeUserPredicateSql()} LIMIT 1`,
      [id]
    );
    return res.rowCount > 0;
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== "42703") throw error;
    const fallback = await query(`SELECT 1 FROM users WHERE id = $1 LIMIT 1`, [id]);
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

/** Strict mutation scope: excludes read-only `observer` job_team members. */
export function applicationEditPredicate(alias: string, userParam: string, hasTeam: boolean): string {
  const teamClause = hasTeam
    ? `OR EXISTS (SELECT 1 FROM job_team scope_jt WHERE scope_jt.job_id = ${alias}.job_id AND scope_jt.user_id = ${userParam}::bigint AND lower(COALESCE(scope_jt.role, '')) <> 'observer')`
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
