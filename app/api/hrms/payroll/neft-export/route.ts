import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { toCsv } from "@/lib/hrms/csv";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requirePermission("payroll.run");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const canManageSalary =
    auth.access.role === "admin" ||
    auth.access.role === "workspace_owner" ||
    auth.access.permissions["salary.manage"] === true;
  if (!canManageSalary) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(request.url);
  const month = Number(url.searchParams.get("month") || 0);
  const year = Number(url.searchParams.get("year") || 0);
  if (!Number.isInteger(month) || !Number.isInteger(year) || month < 1 || month > 12 || year < 2000 || year > 9999) {
    return NextResponse.json({ error: "Valid month (1-12) and year are required." }, { status: 400 });
  }

  try {
    const runRes = await query(`SELECT status FROM payroll_runs WHERE month = $1 AND year = $2 LIMIT 1`, [month, year]);
    const runStatus = String(runRes.rows[0]?.status || "draft");
    if (runStatus !== "approved" && runStatus !== "locked") {
      return NextResponse.json(
        { error: `NEFT/RTGS export requires an approved or locked payroll run (current status: ${runStatus}).` },
        { status: 409 },
      );
    }
    const res = await query(
      `
      SELECT
        p.id AS payslip_id,
        p.employee_id,
        COALESCE(s.employee_code, '') AS employee_code,
        COALESCE(u.full_name, '') AS beneficiary_name,
        COALESCE(u.email, '') AS beneficiary_email,
        COALESCE(NULLIF(to_jsonb(u)->'payslip_details'->>'bankName', ''), '') AS bank_name,
        COALESCE(NULLIF(to_jsonb(u)->'payslip_details'->>'ifscCode', ''), '') AS ifsc_code,
        COALESCE(
          NULLIF(to_jsonb(u)->'payslip_details'->>'bankAccountNumber', ''),
          NULLIF(s.bank_account_number, ''),
          ''
        ) AS account_number,
        p.net_salary,
        p.month,
        p.year
      FROM payslips p
      JOIN users u ON u.id = p.employee_id
      LEFT JOIN salary_structures s ON s.id = p.salary_structure_id
      WHERE p.month = $1 AND p.year = $2
      ORDER BY LOWER(u.full_name) ASC, p.employee_id ASC
      `,
      [month, year],
    );

    const periodLabel = `${year}-${String(month).padStart(2, "0")}`;
    const rows = (res.rows || []).map((row: any) => {
      const accountNumber = String(row.account_number || "").trim();
      const ifsc = String(row.ifsc_code || "").trim().toUpperCase();
      const netAmount = Number(row.net_salary || 0);
      const paymentMode = netAmount >= 200000 ? "RTGS" : "NEFT";
      const missingDetails = !accountNumber || !ifsc ? "MISSING_BANK_OR_IFSC" : "READY";
      return {
        Employee_Code: String(row.employee_code || ""),
        Beneficiary_Name: String(row.beneficiary_name || ""),
        Beneficiary_Email: String(row.beneficiary_email || ""),
        Bank_Name: String(row.bank_name || ""),
        IFSC_Code: ifsc,
        Account_Number: accountNumber,
        Net_Amount_INR: netAmount.toFixed(2),
        Payment_Mode: paymentMode,
        Reference: `SAL-${periodLabel}-${row.payslip_id}`,
        Narration: `Salary ${periodLabel}`,
        Status: missingDetails,
      };
    });

    const csv = rows.length
      ? toCsv(rows)
      : "Employee_Code,Beneficiary_Name,Beneficiary_Email,Bank_Name,IFSC_Code,Account_Number,Net_Amount_INR,Payment_Mode,Reference,Narration,Status";

    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.payroll.neft_exported",
      metadata: { month, year, row_count: rows.length },
    });

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="neft-rtgs-payroll-${periodLabel}.csv"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    console.error("GET /api/hrms/payroll/neft-export", error);
    return NextResponse.json({ error: "Failed to generate NEFT/RTGS export." }, { status: 500 });
  }
}
