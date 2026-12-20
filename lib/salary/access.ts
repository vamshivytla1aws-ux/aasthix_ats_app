import { query } from "@/lib/db";
import type { AuthAccess } from "@/lib/rbac";
import { isPayrollStaff } from "@/lib/hrms/accessRoles";

export function isReportingManager(access: AuthAccess) {
  return access.role === "manager" || access.role === "hiring_manager";
}

export async function canAccessSalaryEmployee(access: AuthAccess, employeeId: number) {
  if (Number(access.user_id) === employeeId || isPayrollStaff(access.role)) return true;
  if (!isReportingManager(access)) return false;
  const team = await query("SELECT 1 FROM users WHERE id = $1 AND reporting_manager_user_id = $2", [employeeId, access.user_id]);
  return team.rowCount > 0;
}
