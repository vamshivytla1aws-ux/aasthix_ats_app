import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import {
  getLatestSalaryStructure,
  getSalaryStructureForMonth,
} from "@/lib/salary/service";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import { selfServiceSalaryOverview } from "@/lib/salary/overview";
import { query } from "@/lib/db";
import { isHrmsSelfOnly } from "@/lib/hrms/accessRoles";
import { currentPayrollMonth } from "@/lib/salary/monthDays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: { employeeId: string } },
) {
  const auth = await requirePermission("salary.view");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  const employeeId = Number(params.employeeId);
  if (!Number.isInteger(employeeId) || employeeId <= 0) {
    return NextResponse.json({ error: "Invalid employee id" }, { status: 400 });
  }
  if (!(await canAccessSalaryEmployee(auth.access, employeeId))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const selfService = isHrmsSelfOnly(auth.access.role);
  const month = new URL(request.url).searchParams.get("month") ?? (selfService ? currentPayrollMonth() : null);
  if (
    month !== null &&
    (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || Number(month.slice(0, 4)) < 2000)
  ) {
    return NextResponse.json(
      { error: "Select a valid salary month." },
      { status: 400 },
    );
  }
  try {
    const data = month
      ? await getSalaryStructureForMonth(
          employeeId,
          Number(month.slice(5)),
          Number(month.slice(0, 4)),
        )
      : await getLatestSalaryStructure(employeeId);
    if (!data) {
      const next =
        month && !selfService
          ? (
              await query(
                "SELECT MIN(effective_from)::text AS effective_from FROM salary_structures WHERE employee_id=$1 AND effective_from>$2::date",
                [employeeId, month + "-01"],
              )
            ).rows[0]?.effective_from
          : null;
      return NextResponse.json(
        {
          error: "No salary setup applies to the selected month.",
          nextEffectiveMonth: next?.slice(0, 7) ?? null,
        },
        { status: 404 },
      );
    }
    return NextResponse.json(
      selfService ? await selfServiceSalaryOverview(employeeId, data) : data,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Unable to load salary structure", error);
    return NextResponse.json(
      { error: "Unable to load the salary setup. Please try again." },
      { status: 500 },
    );
  }
}
