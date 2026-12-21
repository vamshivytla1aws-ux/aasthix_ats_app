import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { getEmployeeCompliance } from "@/lib/hrms/documents";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const employeeIdFromQuery = parsePositiveInt(url.searchParams.get("employeeId"));
  const employeeId = employeeIdFromQuery ?? access.user_id;

  const normalizedRole = String(access.role || "").toLowerCase();
  const hasAll =
    normalizedRole === "admin" ||
    normalizedRole === "workspace_owner" ||
    Boolean(access.permissions["documents.view_all"]);
  const isSelf = employeeId === access.user_id;

  if (!hasAll && !isSelf) {
    if (!access.permissions["documents.view_team"]) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const teamCheck = await query(
      `SELECT 1 FROM users WHERE id = $1 AND reporting_manager_user_id = $2 LIMIT 1`,
      [employeeId, access.user_id],
    );
    if (!teamCheck.rowCount) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  const compliance = await getEmployeeCompliance({ employeeId });
  if (!compliance) return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  return NextResponse.json({ compliance });
}
