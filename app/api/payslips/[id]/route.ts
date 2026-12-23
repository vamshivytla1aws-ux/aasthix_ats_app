import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { pool, query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { withEmployeeSnapshot } from "@/lib/salary/employeeSnapshot";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import { getPayrollRunByMonthYear } from "@/lib/hrms/payroll";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("salary.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const access = auth.access;
  const employeeId = Number(params.id);
  if (!Number.isFinite(employeeId) || employeeId <= 0) {
    return NextResponse.json({ error: "Invalid employee id" }, { status: 400 });
  }
  if (!await canAccessSalaryEmployee(access, employeeId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const res = await query(
    `
    SELECT p.id, p.month, p.year, p.paid_days, p.lop_days, p.gross_monthly, p.total_deductions, p.net_salary, p.net_salary_words, p.generated_at, p.employee_snapshot,
           s.employee_code, s.department, s.designation, u.full_name AS employee_name
    FROM payslips p
    JOIN salary_structures s ON s.id = p.salary_structure_id
    JOIN users u ON u.id = p.employee_id
    WHERE p.employee_id = $1
    ORDER BY p.year DESC, p.month DESC, p.generated_at DESC
    `,
    [employeeId]
  );
  return NextResponse.json({
    payslips: res.rows.map(withEmployeeSnapshot).map((row: any) => ({
      id: Number(row.id),
      month: Number(row.month),
      year: Number(row.year),
      paid_days: Number(row.paid_days || 0),
      lop_days: Number(row.lop_days || 0),
      gross_monthly: Number(row.gross_monthly || 0),
      total_deductions: Number(row.total_deductions || 0),
      net_salary: Number(row.net_salary || 0),
      net_salary_words: String(row.net_salary_words || ""),
      generated_at: String(row.generated_at),
      employee_code: String(row.employee_code || ""),
      employee_name: String(row.employee_name || ""),
      department: row.department ? String(row.department) : "",
      designation: row.designation ? String(row.designation) : "",
    })),
  });
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("salary.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const payslipId = Number(params.id);
  if (!Number.isFinite(payslipId) || payslipId <= 0) {
    return NextResponse.json({ error: "Invalid payslip id" }, { status: 400 });
  }

  const exists = await query(`SELECT employee_id, month, year FROM payslips WHERE id = $1 LIMIT 1`, [payslipId]);
  if (exists.rowCount === 0) {
    return NextResponse.json(
      {
        operation_status: "blocked",
        user_message: "Payslip not found.",
      },
      { status: 404 },
    );
  }
  const payslip = exists.rows[0];
  if((await query('SELECT 1 FROM payslips WHERE id=$1 AND pdf_blob IS NOT NULL',[payslipId])).rowCount)return NextResponse.json({error:'Issued payslips are retained. Use a correction with a reason instead of deleting the historical PDF.'},{status:409});
  if (!await canAccessSalaryEmployee(auth.access, Number(payslip.employee_id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const runStatus = (await getPayrollRunByMonthYear(Number(payslip.month), Number(payslip.year)))?.status;
  if (runStatus === "locked" || runStatus === "approved") {
    return NextResponse.json({ error: "Payroll month is approved or locked. The payslip cannot be deleted." }, { status: 409 });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM payslip_line_items WHERE payslip_id = $1`, [payslipId]);
    await client.query(`DELETE FROM payslips WHERE id = $1`, [payslipId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "hrms.payslip.deleted",
    metadata: { payslip_id: payslipId, employee_id: Number(payslip.employee_id), month: Number(payslip.month), year: Number(payslip.year) },
  });
  return NextResponse.json({
    operation_status: "success",
    user_message: "Payslip deleted successfully.",
  });
}
