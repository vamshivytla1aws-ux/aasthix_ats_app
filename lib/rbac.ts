import { query } from "@/lib/db";
import { enforceSelfServiceDependencies } from "@/lib/hrms/employeeFeatures";
import { isHrmsSelfOnly } from "@/lib/hrms/accessRoles";
import { requireAuthUser } from "@/lib/authServer";
import { APP_ROLES as APP_ROLES_CONST, INVITE_ROLES as INVITE_ROLES_CONST } from "@/lib/rbacConstants";

export const BOARD_PERMISSION_KEYS = [
  "dashboard.view",
  "attendance.view_self",
  "attendance.manage_self",
  "attendance.view_all",
  "attendance.manage_all",
  "timesheet.view_self",
  "timesheet.manage_self",
  "timesheet.view_all",
  "timesheet.manage_all",
  "team_calendar.view",
  "team_calendar.manage",
  "leave.view_self",
  "leave.apply_self",
  "leave.approve_team",
  "leave.manage_policy",
  "employee_directory.view_self",
  "employee_directory.view_team",
  "employee_directory.view_all",
  "employee_directory.manage",
  "documents.view_self",
  "documents.view_team",
  "documents.view_all",
  "documents.manage",
  "onboarding_exit.view_self",
  "onboarding_exit.view_team",
  "onboarding_exit.view_all",
  "onboarding_exit.manage",
  "attendance_rules.manage",
  "attendance_corrections.manage",
  "wfh.manage",
  "payroll.run",
  "payroll.approve",
  "performance.view_self",
  "performance.view_team",
  "performance.view_all",
  "performance.manage",
  "salary.view",
  "salary.manage",
  "candidates.view",
  "candidates.manage",
  "jobs.view",
  "jobs.manage",
  "pipeline.view",
  "pipeline.manage",
  "interviews.view",
  "interviews.manage",
  "ai_interviews.view",
  "ai_interviews.create",
  "ai_interviews.update",
  "ai_interviews.cancel",
  "ai_interviews.delete",
  "ai_interviews.review",
  "ai_interviews.delete_recording",
  "vendors.view",
  "vendors.manage",
  "alerts.view",
  "approvals.manage",
  "hiring_manager.view",
  "recruiter.view",
  "coordinator.view",
  "chat.view",
  "finance.view",
  "finance.manage",
  "finance.post",
  "finance.lock",
  "finance.restore",
  "more_modules.view",
  "analytics.view",
  "settings.view",
  "settings.manage",
  "access_control.view",
  "access_control.manage",
  "audit.view",
] as const;

export type BoardPermissionKey = (typeof BOARD_PERMISSION_KEYS)[number];

export const APP_ROLES = APP_ROLES_CONST;
export type AppRole = (typeof APP_ROLES)[number];

export const INVITE_ROLES = INVITE_ROLES_CONST;
export type InviteRole = (typeof INVITE_ROLES)[number];

export type AuthAccess = {
  user_id: number;
  email: string;
  role: string;
  permissions: Record<string, boolean>;
  access_scope: "own" | "team" | "all";
};

function allFalse(): Record<BoardPermissionKey, boolean> {
  return Object.fromEntries(BOARD_PERMISSION_KEYS.map((k) => [k, false])) as Record<
    BoardPermissionKey,
    boolean
  >;
}

function mergeBaseline(partial: Partial<Record<BoardPermissionKey, boolean>>): Record<BoardPermissionKey, boolean> {
  const b = allFalse();
  for (const k of BOARD_PERMISSION_KEYS) {
    if (k in partial) b[k] = Boolean(partial[k]);
  }
  return b;
}

/** Default access for new `user` role (overridable by explicit user_permissions rows). */
const BASELINE_USER = mergeBaseline({
  "dashboard.view": true,
  "attendance.view_self": true,
  "attendance.manage_self": true,
  "timesheet.view_self": true,
  "timesheet.manage_self": true,
  "candidates.view": true,
  "jobs.view": true,
  "alerts.view": true,
  "chat.view": true,
});

const BASELINE_RECRUITER = mergeBaseline({
  "dashboard.view": true,
  "attendance.view_self": true,
  "attendance.manage_self": true,
  "timesheet.view_self": true,
  "timesheet.manage_self": true,
  "team_calendar.view": true,
  "leave.view_self": true,
  "leave.apply_self": true,
  "employee_directory.view_self": true,
  "documents.view_self": true,
  "onboarding_exit.view_self": true,
  "performance.view_self": true,
  "salary.view": true,
  "candidates.view": true,
  "candidates.manage": true,
  "jobs.view": true,
  "jobs.manage": true,
  "pipeline.view": true,
  "pipeline.manage": true,
  "interviews.view": true,
  "interviews.manage": true,
  "ai_interviews.view": true,
  "ai_interviews.create": true,
  "ai_interviews.update": true,
  "ai_interviews.cancel": true,
  "ai_interviews.delete": true,
  "ai_interviews.review": true,
  "ai_interviews.delete_recording": true,
  "alerts.view": true,
  "recruiter.view": true,
  "chat.view": true,
});

const BASELINE_HIRING_MANAGER = mergeBaseline({
  "dashboard.view": true,
  "attendance.view_self": true,
  "attendance.manage_self": true,
  "timesheet.view_self": true,
  "timesheet.manage_self": true,
  "leave.view_self": true,
  "leave.apply_self": true,
  "leave.approve_team": true,
  "employee_directory.view_self": true,
  "employee_directory.view_team": true,
  "documents.view_self": true,
  "documents.view_team": true,
  "onboarding_exit.view_self": true,
  "onboarding_exit.view_team": true,
  "attendance_corrections.manage": true,
  "wfh.manage": true,
  "performance.view_self": true,
  "performance.view_team": true,
  "performance.manage": true,
  "salary.view": true,
  "candidates.view": true,
  "jobs.view": true,
  "pipeline.view": true,
  "interviews.view": true,
  "ai_interviews.view": true,
  "ai_interviews.review": true,
  "vendors.view": true,
  "alerts.view": true,
  "hiring_manager.view": true,
  "chat.view": true,
});

const BASELINE_COORDINATOR = mergeBaseline({
  "dashboard.view": true,
  "attendance.view_self": true,
  "attendance.manage_self": true,
  "attendance.view_all": true,
  "attendance.manage_all": true,
  "timesheet.view_self": true,
  "timesheet.manage_self": true,
  "timesheet.view_all": true,
  "timesheet.manage_all": true,
  "leave.view_self": true,
  "leave.apply_self": true,
  "leave.approve_team": true,
  "leave.manage_policy": true,
  "employee_directory.view_all": true,
  "documents.view_all": true,
  "documents.manage": true,
  "onboarding_exit.view_all": true,
  "onboarding_exit.manage": true,
  "attendance_rules.manage": true,
  "attendance_corrections.manage": true,
  "wfh.manage": true,
  "payroll.run": true,
  "performance.view_all": true,
  "performance.manage": true,
  "pipeline.view": true,
  "pipeline.manage": true,
  "interviews.view": true,
  "interviews.manage": true,
  "alerts.view": true,
  "coordinator.view": true,
  "chat.view": true,
});

const BASELINE_INTERVIEWER = mergeBaseline({
  "dashboard.view": true,
  "attendance.view_self": true,
  "attendance.manage_self": true,
  "timesheet.view_self": true,
  "timesheet.manage_self": true,
  "leave.view_self": true,
  "leave.apply_self": true,
  "employee_directory.view_self": true,
  "documents.view_self": true,
  "onboarding_exit.view_self": true,
  "performance.view_self": true,
  "candidates.view": true,
  "jobs.view": true,
  "interviews.view": true,
  "ai_interviews.view": true,
  "alerts.view": true,
  "chat.view": true,
  "salary.view": true,
});

const BASELINE_EMPLOYEE = mergeBaseline({
  "dashboard.view": true,
  "attendance.view_self": true,
  "attendance.manage_self": true,
  "timesheet.view_self": true,
  "timesheet.manage_self": true,
  "leave.view_self": true,
  "leave.apply_self": true,
  "employee_directory.view_self": true,
  "documents.view_self": true,
  "onboarding_exit.view_self": true,
  "performance.view_self": true,
  "alerts.view": true,
  "chat.view": true,
  "salary.view": true,
});

const BASELINE_HR = mergeBaseline({
  "dashboard.view": true,
  "team_calendar.view": true,
  "team_calendar.manage": true,
  "leave.view_self": true,
  "leave.apply_self": true,
  "leave.approve_team": true,
  "leave.manage_policy": true,
  "employee_directory.view_self": true,
  "employee_directory.view_all": true,
  "employee_directory.manage": true,
  "documents.view_self": true,
  "documents.view_all": true,
  "documents.manage": true,
  "onboarding_exit.view_self": true,
  "onboarding_exit.view_all": true,
  "onboarding_exit.manage": true,
  "attendance.view_self": true,
  "attendance.manage_self": true,
  "attendance.view_all": true,
  "attendance.manage_all": true,
  "attendance_rules.manage": true,
  "attendance_corrections.manage": true,
  "wfh.manage": true,
  "timesheet.view_self": true,
  "timesheet.manage_self": true,
  "timesheet.view_all": true,
  "timesheet.manage_all": true,
  "salary.view": true,
  "salary.manage": true,
  "payroll.run": true,
  "payroll.approve": true,
  "performance.view_self": true,
  "performance.view_all": true,
  "performance.manage": true,
  "alerts.view": true,
  "chat.view": true,
  "analytics.view": true,
});

export function baselineForRole(role: string): Record<BoardPermissionKey, boolean> {
  switch (role) {
    case "workspace_owner": {
      const b = allFalse();
      for (const k of BOARD_PERMISSION_KEYS) b[k] = true;
      return b;
    }
    case "admin": {
      // Complete access to the board except workspace-owner-only destructive/ownership actions
      // (workspace deletion, ownership transfer, Finance backup/restore, webhook secret rotation).
      const b = allFalse();
      for (const k of BOARD_PERMISSION_KEYS) b[k] = true;
      b["finance.restore"] = false;
      return b;
    }
    case "hr":
      return BASELINE_HR;
    case "recruiter":
      return BASELINE_RECRUITER;
    case "hiring_manager":
      return BASELINE_HIRING_MANAGER;
    case "coordinator":
      return BASELINE_COORDINATOR;
    case "interviewer":
      return BASELINE_INTERVIEWER;
    case "employee":
      return BASELINE_EMPLOYEE;
    default:
      return BASELINE_USER;
  }
}

/** Normalize DB role string to canonical role id. */
export function normalizeRole(role: string | null | undefined): string {
  const r = (role || "user").trim().toLowerCase();
  if (r === "workspace_owner" || r === "owner") return "workspace_owner";
  if (r === "admin" || r === "administrator") return "admin";
  if (r === "hr") return "hr";
  if (r === "recruiter") return "recruiter";
  if (r === "manager") return "hiring_manager";
  if (r === "hiring_manager") return "hiring_manager";
  if (r === "coordinator") return "coordinator";
  if (r === "interviewer") return "interviewer";
  if (r === "employee") return "employee";
  return "user";
}

/**
 * Effective permissions = (role baseline ∪ group/template grants), then explicit user_permissions override when present.
 * Explicit deny (`allowed = false`) always wins.
 */
export function getEffectivePermissions(
  roleRaw: string | null | undefined,
  explicit: Map<string, boolean>,
  groupRoles: string[] = [],
  customRoleGrants: Set<string> = new Set(),
  customRoleDenies: Set<string> = new Set()
): Record<string, boolean> {
  const role = normalizeRole(roleRaw);
  const permissions: Record<string, boolean> = {};
  const groupBaselines = groupRoles.map((gr) => baselineForRole(normalizeRole(gr)));
  for (const key of BOARD_PERMISSION_KEYS) {
    if (role === "workspace_owner") {
      permissions[key] = true;
      continue;
    }
    const base =
      Boolean(baselineForRole(role)[key]) ||
      groupBaselines.some((gb) => Boolean(gb[key])) ||
      customRoleGrants.has(key);
    const effective = customRoleDenies.has(key) ? false : base;
    permissions[key] = explicit.has(key) ? Boolean(explicit.get(key)) : effective;
  }
  if (process.env.AI_INTERVIEW_ENABLED === "false") {
    for (const key of BOARD_PERMISSION_KEYS) {
      if (key.startsWith("ai_interviews.")) permissions[key] = false;
    }
  }
  if (role === "recruiter") {
    for (const key of BOARD_PERMISSION_KEYS) {
      const blockedByDefault =
        key === "more_modules.view" ||
        key === "analytics.view" ||
        key === "audit.view" ||
        key.startsWith("vendors.") ||
        key.startsWith("finance.") ||
        key.startsWith("access_control.") ||
        key.startsWith("settings.");
      if (blockedByDefault && !explicit.has(key)) {
        permissions[key] = false;
      }
    }
  }
  if (isHrmsSelfOnly(role)) {
    for (const key of BOARD_PERMISSION_KEYS) {
      if (/^(salary\.manage|payroll\.|attendance_rules\.|attendance_corrections\.manage|wfh\.manage)/.test(key)
        || /^(employee_directory|documents|onboarding_exit|performance|attendance|timesheet)\.(view_all|view_team|manage_all|manage)$/.test(key)
        || key === "leave.manage_policy" || key === "leave.approve_team") {
        permissions[key] = false;
      }
    }
  }
  return enforceSelfServiceDependencies(permissions);
}

export async function getAuthAccess() {
  const auth = await requireAuthUser();
  if (!auth) return null;
  return loadUserAccess(auth.user_id,Number(auth.token_version||1));
}

/** Background payroll jobs revalidate the actor against current roles and overrides. */
export async function loadUserAccess(userId:number,tokenVersion?:number, db: { query: typeof query } = { query }) {

  const userRes = await db.query(
    `SELECT id, email, role, COALESCE(is_active, true) AS is_active,
            COALESCE(access_scope, 'own') AS access_scope, COALESCE(token_version, 1) AS token_version, employment_status,
            temporary_password_expires_at
     FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  if (userRes.rowCount === 0) return null;

  const row = userRes.rows[0] as { id: number; email: string; role: string | null; is_active: boolean; access_scope: "own" | "team" | "all"; token_version: number; employment_status?: string; temporary_password_expires_at?: Date | null };
  if (!row.is_active || row.temporary_password_expires_at || (tokenVersion!=null&&tokenVersion!==Number(row.token_version||1))) return null;
  const configuredOwner = process.env.WORKSPACE_OWNER_EMAIL?.trim().toLowerCase();
  const role = configuredOwner && row.email.trim().toLowerCase() === configuredOwner ? "workspace_owner" : normalizeRole(row.role);
  if (["inactive", "resigned"].includes(String(row.employment_status || "").toLowerCase())) return null;

  const explicit = new Map<string, boolean>();
  try {
    const permRes = await db.query(
      `SELECT permission_key, allowed FROM user_permissions WHERE user_id = $1`,
      [userId]
    );
    for (const r of permRes.rows as Array<{ permission_key: string; allowed: boolean }>) {
      explicit.set(r.permission_key, Boolean(r.allowed));
    }
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? (error as { code?: unknown }).code : undefined;
    if (code !== "42P01" && code !== "42703") throw error;
    console.warn("[rbac] user_permissions table unavailable; falling back to role baseline", error);
  }

  const groupRoles: string[] = [];
  const customRoleGrants = new Set<string>();
  const customRoleDenies = new Set<string>();
  try {
    const grRes = await db.query(
      `SELECT DISTINCT gr.role_key
       FROM user_group_members gm
       JOIN user_groups g ON g.id = gm.group_id AND g.is_active = TRUE
       JOIN user_group_roles gr ON gr.group_id = gm.group_id
       WHERE gm.user_id = $1`,
      [userId]
    );
    for (const r of grRes.rows as Array<{ role_key: string }>) {
      if (r.role_key) groupRoles.push(r.role_key);
    }

    const customKeys = [...new Set([role, ...groupRoles])];
    const crRes = await db.query(
      `SELECT DISTINCT rp.permission_key, rp.allowed
       FROM rbac_roles rr
       JOIN rbac_role_permissions rp ON rp.role_id = rr.id
       WHERE rr.is_active = TRUE AND rr.role_key = ANY($1::text[])`,
      [customKeys]
    );
    for (const r of crRes.rows as Array<{ permission_key: string; allowed: boolean }>) {
      if (!r.permission_key) continue;
      if (r.allowed) customRoleGrants.add(r.permission_key);
      else customRoleDenies.add(r.permission_key);
    }
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? (error as { code?: unknown }).code : undefined;
    if (code !== "42P01" && code !== "42703") throw error;
  }

  const permissions = getEffectivePermissions(role, explicit, groupRoles, customRoleGrants, customRoleDenies);

  return {
    user_id: Number(row.id),
    email: row.email,
    role,
    permissions,
    access_scope: role === "workspace_owner" ? "all" : row.access_scope,
  } satisfies AuthAccess;
}

export async function requireAdmin() {
  const access = await getAuthAccess();
  if (!access) return { ok: false as const, status: 401, error: "Unauthorized" };
  if (access.role !== "admin" && access.role !== "workspace_owner") return { ok: false as const, status: 403, error: "Forbidden" };
  return { ok: true as const, access };
}

export async function requireWorkspaceOwner() {
  const access = await getAuthAccess();
  if (!access) return { ok: false as const, status: 401, error: "Unauthorized" };
  if (access.role !== "workspace_owner") return { ok: false as const, status: 403, error: "Workspace owner access required" };
  return { ok: true as const, access };
}

export async function requirePermission(permissionKey: BoardPermissionKey) {
  const access = await getAuthAccess();
  if (!access) return { ok: false as const, status: 401, error: "Unauthorized" };
  if (!access.permissions[permissionKey]) return { ok: false as const, status: 403, error: "Forbidden" };
  return { ok: true as const, access };
}
