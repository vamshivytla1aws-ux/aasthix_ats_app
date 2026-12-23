import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const role = String(access.role || "").toLowerCase();
  const allowed =
    role === "admin" ||
    role === "workspace_owner" ||
    access.permissions["employee_directory.view_all"] === true ||
    access.permissions["employee_directory.view_team"] === true ||
    access.permissions["employee_directory.view_self"] === true;

  if (!allowed) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const res = await query(
      `SELECT
         u.id,
         COALESCE(u.full_name, u.email) AS full_name,
         u.email,
         u.role,
         u.department,
         u.designation,
         COALESCE(u.employment_status, 'active') AS employment_status,
         COALESCE(u.reporting_manager_user_id, emm.manager_user_id) AS reporting_manager_user_id
       FROM users u
       LEFT JOIN employee_manager_map emm ON emm.user_id = u.id
       WHERE COALESCE(u.employment_status, 'active') <> 'resigned'
         AND COALESCE(u.is_active, TRUE) = TRUE
       ORDER BY LOWER(COALESCE(u.department, 'zzz')) ASC, LOWER(COALESCE(u.full_name, u.email)) ASC`,
      [],
    );

    const canManage =
      role === "admin" ||
      role === "workspace_owner" ||
      access.permissions["employee_directory.view_all"] === true;

    const nodes = (res.rows || []).map((row: Record<string, unknown>) =>
      canManage
        ? row
        : {
            id: row.id,
            full_name: row.full_name,
            department: row.department,
            designation: row.designation,
            employment_status: row.employment_status,
            reporting_manager_user_id: row.reporting_manager_user_id,
          },
    );

    return NextResponse.json(
      { nodes, can_open_profile: canManage },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    console.error("GET /api/hrms/org-chart", err);
    return NextResponse.json({ error: "Failed to load org chart." }, { status: 500 });
  }
}
