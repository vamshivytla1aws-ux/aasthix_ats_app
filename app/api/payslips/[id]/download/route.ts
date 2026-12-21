import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import { ensurePayslipPdf } from "@/lib/salary/payslipPdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("salary.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const payslipId = Number(params.id);
  if (!Number.isFinite(payslipId) || payslipId <= 0) {
    return NextResponse.json({ error: "Invalid payslip id" }, { status: 400 });
  }
  const result = await ensurePayslipPdf(payslipId, (employeeId) =>
    canAccessSalaryEmployee(auth.access, employeeId),
  );
  if (result.status === "not_found") return NextResponse.json({ error: "Payslip not found" }, { status: 404 });
  if (result.status === "forbidden") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return new NextResponse(new Uint8Array(result.pdfBuffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
