/**
 * Post-login default when no `next` query is provided.
 * Recruiter/coordinator → pipeline; hiring manager → requisitions (approvals) or interviews.
 */
export function resolveDefaultLandingPath(role: string, permissions: Record<string, boolean>): string {
  if (role === "employee" || role === "hr") return "/hrms";
  const admin = role === "admin";
  const ok = (key: string) => admin || permissions[key] !== false;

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
