import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import { buildCtcPdf } from "@/lib/salary/ctcPdf";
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
  if (!(await canAccessSalaryEmployee(auth.access, employeeId)))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const structureId = Number(
    new URL(request.url).searchParams.get("structureId") || 0,
  );
  const row = (
    await query(
      "SELECT s.id,s.payroll_package,s.effective_from::text FROM salary_structures s WHERE employee_id=$1 AND payroll_package IS NOT NULL" +
        (structureId ? " AND id=$2" : "") +
        " ORDER BY effective_from DESC,id DESC LIMIT 1",
      structureId ? [employeeId, structureId] : [employeeId],
    )
  ).rows[0];
  if (!row)
    return NextResponse.json(
      { error: "No approved CTC breakup found." },
      { status: 404 },
    );
  const payload = row.payroll_package;
  const pdf = await buildCtcPdf(
    payload.employeeName || "Employee",
    payload.employeeCode || String(employeeId),
    row.effective_from.slice(0, 7),
    payload,
  );
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="ctc-${employeeId}-${row.id}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
