import { getAuthAccess, normalizeRole, type AuthAccess } from "@/lib/rbac";

/**
 * Allows workspace_owner OR any active user delegated `access_control.manage`.
 * Escalation guards (`canMutateAdminUser`) still protect workspace_owner & admin changes.
 */
export async function requireAccessControlManager(): Promise<
  | { ok: true; access: AuthAccess; isOwner: boolean }
  | { ok: false; status: 401 | 403; error: string }
> {
  const access = await getAuthAccess();
  if (!access) return { ok: false, status: 401, error: "Unauthorized" };
  const isOwner = normalizeRole(access.role) === "workspace_owner";
  if (isOwner || access.permissions["access_control.manage"] === true) {
    return { ok: true, access, isOwner };
  }
  return { ok: false, status: 403, error: "Access control management permission required" };
}

export async function requireWorkspaceOwnerOrAdmin(): Promise<
  | { ok: true; access: AuthAccess; isOwner: boolean }
  | { ok: false; status: 401 | 403; error: string }
> {
  const access = await getAuthAccess();
  if (!access) return { ok: false, status: 401, error: "Unauthorized" };
  const role = normalizeRole(access.role);
  if (role === "workspace_owner" || role === "admin") {
    return { ok: true, access, isOwner: role === "workspace_owner" };
  }
  return { ok: false, status: 403, error: "Administrator or workspace owner access required" };
}

export function isWorkspaceOwnerRow(user: { role: string | null; email: string | null }): boolean {
  const configured = process.env.WORKSPACE_OWNER_EMAIL?.trim().toLowerCase();
  if (configured && String(user.email || "").trim().toLowerCase() === configured) return true;
  return normalizeRole(user.role) === "workspace_owner";
}

export function canDelegatedAdminAssignRole(isOwner: boolean, nextRole: string): boolean {
  if (isOwner) return true;
  const r = normalizeRole(nextRole);
  return r !== "workspace_owner" && r !== "admin";
}

/** Explicit guardrail: only the Workspace Owner may ever delete the workspace. */
export function assertCanDeleteWorkspace(roleRaw: string | null | undefined): { allowed: true } | { allowed: false; error: string } {
  if (normalizeRole(roleRaw) === "workspace_owner") return { allowed: true };
  return { allowed: false, error: "Only the workspace owner can delete the workspace." };
}
