/**
 * Post-login default when no `next` query is provided.
 * Recruiter/coordinator → pipeline; hiring manager → requisitions (approvals) or interviews.
 */
export function resolveDefaultLandingPath(role: string, permissions: Record<string, boolean>): string {
  const normalized = String(role || "").toLowerCase();
  if (normalized === "employee" || normalized === "hr") return "/hrms";
  const admin = normalized === "admin" || normalized === "workspace_owner" || normalized === "owner";
  const ok = (key: string) => permissions[key] === true;

  if (admin) return "/dashboard";

  if (ok("recruiter.view") || ok("coordinator.view")) {
    if (ok("pipeline.view")) return "/pipeline";
    return "/dashboard";
  }

  if (ok("hiring_manager.view")) {
    if (ok("approvals.manage")) return "/jobs?view=requisition";
    if (ok("interviews.view")) return "/interviews";
    return "/dashboard";
  }

  return "/dashboard";
}
