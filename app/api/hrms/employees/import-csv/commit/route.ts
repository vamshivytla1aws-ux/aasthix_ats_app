import { NextResponse } from "next/server";
import { normalizeRole, requirePermission } from "@/lib/rbac";
import { canDelegatedAdminAssignRole } from "@/lib/admin/accessAuth";
import { importEmployees, type EmployeeDirectoryInput } from "@/lib/hrms/employeeDirectory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await requirePermission("employee_directory.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = (await request.json().catch(() => null)) as
    | { rows?: Array<{ normalized?: EmployeeDirectoryInput; status?: string }> }
    | null;
  if (!body || !Array.isArray(body.rows)) {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const rows = body.rows
    .filter((item) => item?.status === "valid" && item.normalized)
    .map((item) => item.normalized as EmployeeDirectoryInput);

  const isOwner = normalizeRole(auth.access.role) === "workspace_owner";
  if (rows.some((row) => !canDelegatedAdminAssignRole(isOwner, String(row.role || "employee")))) {
    return NextResponse.json(
      { operation_status: "blocked", error: "Only the workspace owner can import Admin or Owner accounts." },
      { status: 403 },
    );
  }
  const canAssignPrivileged = Boolean(auth.access.permissions["access_control.manage"]) || isOwner;
  if (!canAssignPrivileged && rows.some((row) => ["hr", "coordinator"].includes(String(row.role || "").trim().toLowerCase()))) {
    return NextResponse.json({ operation_status: "blocked", error: "Use Access Control to assign privileged roles via import." }, { status: 403 });
  }

  if (rows.length === 0) {
    return NextResponse.json(
      {
        operation_status: "blocked",
        error: "No valid rows available for import.",
        user_message: "No valid rows available for import.",
      },
      { status: 400 },
    );
  }

  let result;
  try { result = await importEmployees(rows, auth.access.user_id); }
  catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
    return NextResponse.json({ operation_status: "error", user_message: error instanceof Error ? error.message : "Unable to import employees." }, { status: code === "EMPLOYEE_SCHEMA_OUTDATED" ? 503 : 400 });
  }
  return NextResponse.json({
    operation_status: "success",
    user_message: `Imported ${result.created} employees successfully.`,
    created: result.created,
  });
}
