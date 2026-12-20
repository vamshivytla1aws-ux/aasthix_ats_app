export function isPayrollStaff(role: string) {
  return role === "workspace_owner" || role === "admin" || role === "hr";
}

export function isHrmsSelfOnly(role: string) {
  return role === "employee" || role === "recruiter";
}
