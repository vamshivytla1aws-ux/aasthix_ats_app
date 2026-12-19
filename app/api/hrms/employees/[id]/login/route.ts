import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { renewTemporaryPassword } from "@/lib/temporaryPasswords";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function employeeAccount(id: string) {
  const employeeId = Number(id);
  if (!Number.isInteger(employeeId) || employeeId <= 0) return null;
  const result = await query(`SELECT id, email, role, COALESCE(is_active, true) AS is_active,
    employment_status, password_hash IS NOT NULL AS login_ready, temporary_password_expires_at,
    COALESCE(token_version, 1) AS token_version FROM users WHERE id = $1`, [employeeId]);
  return result.rows[0] as { id: number; email: string; role: string; is_active: boolean; employment_status: string; login_ready: boolean; temporary_password_expires_at: Date | null; token_version: number } | undefined;
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("employee_directory.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const employee = await employeeAccount(params.id);
  if (!employee) return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  if (employee.role !== "employee") return NextResponse.json({ error: "This account uses staff sign in. Employee HRMS sign in requires the employee role." }, { status: 409 });
  return NextResponse.json({ email: employee.email, loginReady: employee.login_ready, expiresAt: employee.temporary_password_expires_at || null,
    active: employee.is_active && !["inactive", "resigned"].includes(employee.employment_status), loginPath: "/employee/login" });
}

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("employee_directory.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const employee = await employeeAccount(params.id);
  if (!employee) return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  if (employee.role !== "employee") return NextResponse.json({ error: "Only employee accounts can be configured here." }, { status: 403 });
  if (!employee.is_active || ["inactive", "resigned"].includes(employee.employment_status)) return NextResponse.json({ error: "Activate the employee record before setting up login." }, { status: 409 });
  try {
    const credential = await renewTemporaryPassword(employee.id, "employee", employee.token_version);
    if (!credential) return NextResponse.json({ error: "Employee access changed. Reload the record." }, { status: 409 });
    await writeAuditLog({ actorUserId: auth.access.user_id, action: "hrms.employee.login_configured", metadata: { employee_id: employee.id } });
    return NextResponse.json(credential, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Unable to configure employee sign-in", error);
    return NextResponse.json({ error: "Could not generate a temporary password. Try again." }, { status: 500 });
  }
}
