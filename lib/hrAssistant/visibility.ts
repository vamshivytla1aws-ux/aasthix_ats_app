import { query } from "@/lib/db";
import type { AuthAccess } from "@/lib/rbac";

let jobTeamCache: { value: boolean; expiresAt: number } | null = null;
const JOB_TEAM_TRUE_TTL_MS = 60_000;
const JOB_TEAM_MISSING_TTL_MS = 15_000;

export async function hasJobTeamTable(): Promise<boolean> {
  const now = Date.now();
  if (jobTeamCache && now < jobTeamCache.expiresAt) return jobTeamCache.value;
  try {
    await query(`SELECT 1 FROM job_team LIMIT 0`, []);
    jobTeamCache = { value: true, expiresAt: now + JOB_TEAM_TRUE_TTL_MS };
    return true;
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P01") {
      jobTeamCache = { value: false, expiresAt: now + JOB_TEAM_MISSING_TTL_MS };
    } else {
      console.error("hrAssistant hasJobTeamTable check failed", error);
    }
    return false;
  }
}

export function isAdmin(access: AuthAccess) {
  const role = String(access.role || "").toLowerCase();
  return role === "admin" || role === "workspace_owner" || role === "owner";
}

export async function applicationsScopeSql(access: AuthAccess, params: unknown[]) {
  if (isAdmin(access)) return "TRUE";
  const uid = access.user_id;
  if (await hasJobTeamTable()) {
    params.push(uid);
    const i = params.length;
    return `(a.created_by_user_id = $${i} OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = a.job_id AND jt.user_id = $${i}))`;
  }
  params.push(uid);
  const i = params.length;
  return `a.created_by_user_id = $${i}`;
}

export function candidatesScopeSql(access: AuthAccess, params: unknown[], alias = "c") {
  if (isAdmin(access)) return "TRUE";
  params.push(access.user_id);
  const i = params.length;
  return `${alias}.created_by_user_id = $${i}`;
}

export async function jobsScopeSql(access: AuthAccess, params: unknown[], alias = "j") {
  if (isAdmin(access)) return "TRUE";
  const uid = access.user_id;
  if (await hasJobTeamTable()) {
    params.push(uid);
    const i = params.length;
    return `(${alias}.created_by_user_id = $${i} OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = ${alias}.id AND jt.user_id = $${i}))`;
  }
  params.push(uid);
  const i = params.length;
  return `${alias}.created_by_user_id = $${i}`;
}
