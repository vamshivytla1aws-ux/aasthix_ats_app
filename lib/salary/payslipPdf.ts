import { query } from "@/lib/db";
import { withEmployeeSnapshot } from "@/lib/salary/employeeSnapshot";
import { buildPayslipPdf } from "@/lib/pdf/payslipExport";
import { amountToRupeesWords } from "@/lib/salary/numberToWords";
import type { PayslipTaxSheetSnapshot } from "@/lib/salary/types";

function toDateOnly(value: unknown): string {
  if (!value) return "-";
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return raw;
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function fyAprilIndex(month: number) {
  return month >= 4 ? month - 4 : month + 8;
}

export async function ensurePayslipPdf(
  payslipId: number,
  authorize?: (employeeId: number) => Promise<boolean>,
): Promise<
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      row: Record<string, unknown>;
      employeeId: number;
      pdfBuffer: Buffer;
      filename: string;
      monthLabel: string;
    }
> {
  const res = await query(
    `
    SELECT p.id, p.employee_id, p.month, p.year, p.paid_days, p.lop_days, p.gross_monthly, p.total_deductions, p.net_salary, p.net_salary_words, p.tax_sheet_snapshot, p.pdf_blob, p.employee_snapshot,
           u.full_name, u.email AS employee_email,
           s.employee_code, s.department, s.designation, s.date_of_joining, s.pan, s.uan_number, s.pf_number, s.bank_account_number, s.work_location, s.agreed_breakup
    FROM payslips p
    JOIN users u ON u.id = p.employee_id
    LEFT JOIN salary_structures s ON s.id = p.salary_structure_id
    WHERE p.id = $1
    LIMIT 1
    `,
    [payslipId],
  );
  if (res.rowCount === 0) return { status: "not_found" };

  let row = res.rows[0] as Record<string, unknown>;
  const employeeId = Number(row.employee_id || 0);
  if (authorize && !(await authorize(employeeId))) return { status: "forbidden" };
  row = withEmployeeSnapshot(row as any);
  const monthLabel = new Date(Date.UTC(Number(row.year), Number(row.month) - 1, 1)).toLocaleString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });

  let pdfBuffer = row.pdf_blob as Buffer | null;
  const simple = row.snapshot_simple ?? Boolean(row.agreed_breakup);

  if (!pdfBuffer) {
    const itemsRes = await query(
      `
      SELECT item_class, name, annual_amount, monthly_amount, amount_for_month, sort_order
      FROM payslip_line_items
      WHERE payslip_id = $1
      ORDER BY sort_order ASC, id ASC
      `,
      [payslipId],
    );
    const earnings = itemsRes.rows
      .filter((r: any) => r.item_class === "earning")
      .map((r: any) => ({
        name: String(r.name || "-"),
        annual: Number(r.annual_amount || 0),
        monthly: Number(r.monthly_amount || 0),
        amountForMonth: Number(r.amount_for_month || 0),
      }));
    const deductions = itemsRes.rows
      .filter((r: any) => r.item_class === "deduction")
      .map((r: any) => ({
        name: String(r.name || "-"),
        annual: Number(r.annual_amount || 0),
        monthly: Number(r.monthly_amount || 0),
        amountForMonth: Number(r.amount_for_month || 0),
      }));

    let taxSheetSnapshot: PayslipTaxSheetSnapshot | null =
      typeof row.tax_sheet_snapshot === "string"
        ? (JSON.parse(row.tax_sheet_snapshot) as PayslipTaxSheetSnapshot)
        : (row.tax_sheet_snapshot as PayslipTaxSheetSnapshot | null);

    if (!taxSheetSnapshot && !simple) {
      const tdsMonthly = Number(
        deductions.find((d: { name: string; amountForMonth: number }) => d.name.toLowerCase().includes("tds"))
          ?.amountForMonth || 0,
      );
      const annualTotalIncome = Math.round(Number(row.gross_monthly || 0) * 12 * 100) / 100;
      const standardDeduction = 75000;
      const taxable = Math.max(0, annualTotalIncome - standardDeduction);
      const totalIncomeTaxPayable = Math.round(tdsMonthly * 12 * 100) / 100;
      const incomeTaxPayable = Math.round((totalIncomeTaxPayable / 1.04) * 100) / 100;
      const cess = Math.round((totalIncomeTaxPayable - incomeTaxPayable) * 100) / 100;
      const monthIndex = fyAprilIndex(Number(row.month));
      const monthlyTaxDeduction = new Array(12).fill(0);
      monthlyTaxDeduction[monthIndex] = tdsMonthly;
      taxSheetSnapshot = {
        titleMonthLabel: monthLabel,
        totalIncomeActualYtd: Number(row.gross_monthly || 0),
        projectedIncomeTillMarch: annualTotalIncome,
        annualTotalIncome,
        additionalIncome: 0,
        totalGrossIncome: annualTotalIncome,
        actualHraReceived: 0,
        grossSalaryBeforeStdDeduction: annualTotalIncome,
        standardDeduction,
        grossSalaryAfterStdDeduction: Math.max(0, annualTotalIncome - standardDeduction),
        totalIncomeFromSalary: Math.max(0, annualTotalIncome - standardDeduction),
        grossTaxableIncome: taxable,
        rebate: 0,
        totalInvestments: 0,
        netTaxableIncomeRoundedOff: Math.round(taxable),
        incomeTaxPayable,
        cess,
        totalIncomeTaxPayable,
        balanceTax: totalIncomeTaxPayable,
        monthlyTaxDeduction,
      };
      await query(`UPDATE payslips SET tax_sheet_snapshot = $2 WHERE id = $1`, [
        payslipId,
        JSON.stringify(taxSheetSnapshot),
      ]);
    }

    const generated = await buildPayslipPdf({
      companyName: "AASTHIX TALENT",
      monthLabel,
      employeeName: String(row.full_name || "Employee"),
      employeeCode: String(row.employee_code || "-"),
      department: String(row.department || "-"),
      designation: String(row.designation || "-"),
      dateOfJoining: toDateOnly(row.date_of_joining),
      pan: String(row.pan || "-"),
      uanNumber: String(row.uan_number || "-"),
      pfNumber: String(row.pf_number || "-"),
      showPfDetails: row.show_pf_details !== false,
      bankAccountNumber: String(row.bank_account_number || "-"),
      workLocation: String(row.work_location || "-"),
      paidDays: Number(row.paid_days || 0),
      lopDays: Number(row.lop_days || 0),
      earnings,
      deductions,
      grossSalary: Number(row.gross_monthly || 0),
      totalDeductions: Number(row.total_deductions || 0),
      netSalary: Number(row.net_salary || 0),
      netSalaryInWords: String(row.net_salary_words || amountToRupeesWords(Math.round(Number(row.net_salary || 0)))),
      taxSheetSnapshot,
      simple: Boolean(simple),
    });
    pdfBuffer = generated;
    await query(`UPDATE payslips SET pdf_blob = $2 WHERE id = $1`, [payslipId, generated]);
  }

  const safeName = String(row.full_name || "employee").replace(/[^a-z0-9_-]+/gi, "_");
  const filename = `payslip-${safeName}-${row.year}-${String(row.month).padStart(2, "0")}.pdf`;
  return { status: "ok", row, employeeId, pdfBuffer, filename, monthLabel };
}
