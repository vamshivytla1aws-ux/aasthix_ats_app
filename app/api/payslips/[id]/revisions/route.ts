import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
) {
  const auth = await requirePermission("salary.view");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  const row = (
    await query("SELECT employee_id FROM payslips WHERE id=$1", [
      Number(params.id),
    ])
  ).rows[0];
  if (!row)
    return NextResponse.json({ error: "Payslip not found." }, { status: 404 });
  if (!(await canAccessSalaryEmployee(auth.access, Number(row.employee_id))))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const revision = Number(
    new URL(request.url).searchParams.get("revisionId") || 0,
  );
  if (revision) {
    const record = (
      await query(
        "SELECT pdf_blob FROM hrms_payslip_revisions WHERE payslip_id=$1 AND id=$2",
        [Number(params.id), revision],
      )
    ).rows[0];
    if (!record?.pdf_blob)
      return NextResponse.json(
        { error: "Original PDF not found." },
        { status: 404 },
      );
    return new NextResponse(record.pdf_blob, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="payslip-${params.id}-revision-${revision}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  }
  const records = (
    await query(
      "SELECT id,reason,revised_at FROM hrms_payslip_revisions WHERE payslip_id=$1 ORDER BY id",
      [Number(params.id)],
    )
  ).rows;
  return NextResponse.json(
    { revisions: records },
    { headers: { "Cache-Control": "no-store" } },
  );
}
