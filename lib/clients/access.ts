import type { AuthAccess } from "@/lib/rbac";

export type MinimalClientAccess = Pick<AuthAccess, "user_id" | "role" | "access_scope"> & {
  permissions?: Record<string, boolean>;
};

export function isClientAdminRole(role: string | null | undefined): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  return normalized === "workspace_owner" || normalized === "owner" || normalized === "admin";
}

export function canSeeAllClients(access: MinimalClientAccess): boolean {
  return isClientAdminRole(access.role) || access.access_scope === "all";
}

export function canManageClients(access: MinimalClientAccess): boolean {
  return isClientAdminRole(access.role) || access.permissions?.["vendors.manage"] === true;
}

export function canEditClient(
  clientOwnerId: number | string | null | undefined,
  access: MinimalClientAccess
): boolean {
  if (!canManageClients(access)) return false;
  if (canSeeAllClients(access)) return true;
  if (clientOwnerId === null || clientOwnerId === undefined || clientOwnerId === "") return false;
  return Number(clientOwnerId) === Number(access.user_id);
}
