import { NextResponse } from "next/server";
import type { AuthAccess } from "@/lib/rbac";
import { fingerprint } from "@/lib/salary/ctcService";
import { amountToRupeesWords } from "@/lib/salary/numberToWords";
import {
  applyPayslipProration,
  getSalaryStructureForMonth,
  toCalcInputFromStructure,
  withSalaryTransaction,
} from "@/lib/salary/service";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import { calculateSalaryStructure } from "@/lib/salary/engine";
import { buildPayslipPdf } from "@/lib/pdf/payslipExport";
import { getMonthlyApprovedLopDays } from "@/lib/leave";
import { getPayrollRunByMonthYear } from "@/lib/hrms/payroll";
import {
  loadActiveTaxConfig,
  calculateAnnualTaxFromConfig,
} from "@/lib/salary/tax";
import type { PayslipTaxSheetSnapshot } from "@/lib/salary/types";
import { getMonthDays } from "@/lib/salary/monthDays";
import { reconcilePaidAmount } from "@/lib/salary/agreed";
import { loadEmployeeSnapshot } from "@/lib/salary/employeeSnapshot";
import {
  generateCtcPayslip,
  type CtcPayslipRequest,
} from "@/lib/salary/ctcPayslip";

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

async function buildTaxSheetSnapshot(
  grossMonthly: number,
  deductions: Array<{ name: string; amountForMonth?: number }>,
  regime: "new_regime" | "old_regime" | "manual_tds",
  month: number,
  monthLabel: string,
): Promise<PayslipTaxSheetSnapshot> {
  const monthIndex = fyAprilIndex(month);
  const annualTotalIncome = Math.round(grossMonthly * 12 * 100) / 100;
  const totalIncomeActualYtd =
    Math.round(grossMonthly * (monthIndex + 1) * 100) / 100;
  const projectedIncomeTillMarch = annualTotalIncome;
  const additionalIncome = 0;
  const actualHraReceived = 0;
  const totalInvestments = 0;
  let standardDeduction = 0;
  let grossTaxableIncome = 0;
  let incomeTaxPayable = 0;
  let cess = 0;
  let totalIncomeTaxPayable = 0;
  let rebate = 0;

  if (regime === "manual_tds") {
    const monthlyTds = Number(
      deductions.find((d) => d.name.toLowerCase().includes("tds"))
        ?.amountForMonth || 0,
    );
    incomeTaxPayable = Math.round(monthlyTds * 12 * 100) / 100;
    cess = 0;
    totalIncomeTaxPayable = incomeTaxPayable;
    grossTaxableIncome = annualTotalIncome;
  } else {
    const cfg = await loadActiveTaxConfig(regime);
    standardDeduction = Number(cfg.standardDeduction || 0);
    const computed = calculateAnnualTaxFromConfig(annualTotalIncome, cfg);
    grossTaxableIncome = Math.round(computed.taxableIncome * 100) / 100;
    const beforeCess = Math.round(computed.annualTaxBeforeCess * 100) / 100;
    incomeTaxPayable = beforeCess;
    totalIncomeTaxPayable = Math.round(computed.annualTax * 100) / 100;
    cess = Math.round((totalIncomeTaxPayable - incomeTaxPayable) * 100) / 100;
    if (computed.taxableIncome <= Number(cfg.rebateThreshold || 0))
      rebate = incomeTaxPayable;
  }

  const monthlyTaxDeduction = new Array(12).fill(0) as number[];
  monthlyTaxDeduction[monthIndex] =
    Math.round((totalIncomeTaxPayable / 12) * 100) / 100;
  return {
    titleMonthLabel: monthLabel,
    totalIncomeActualYtd,
    projectedIncomeTillMarch,
    annualTotalIncome,
    additionalIncome,
    totalGrossIncome: annualTotalIncome,
    actualHraReceived,
    grossSalaryBeforeStdDeduction: annualTotalIncome,
    standardDeduction,
    grossSalaryAfterStdDeduction: Math.max(
      0,
      annualTotalIncome - standardDeduction,
    ),
    totalIncomeFromSalary: Math.max(0, annualTotalIncome - standardDeduction),
    grossTaxableIncome,
    rebate,
    totalInvestments,
    netTaxableIncomeRoundedOff: Math.round(grossTaxableIncome),
    incomeTaxPayable,
    cess,
    totalIncomeTaxPayable,
    balanceTax: totalIncomeTaxPayable,
    monthlyTaxDeduction,
  };
}

export async function generatePayslipForAccess(
  request: Request,
  access: AuthAccess,
) {
  try {
    const auth = { access };
    if (!access.permissions["salary.manage"])
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (auth.access.role === "employee")
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const body = (await request.json().catch(() => null)) as {
      employeeId?: number;
      month?: number;
      year?: number;
      paidDays?: number;
      lopDays?: number;
      definedWorkDays?: number;
      preview?: boolean;
      actualNetPaid?: number;
      previewHash?: string;
      daysConfirmed?: boolean;
      correctionReason?: string;
      showPfDetails?: boolean;
    } | null;
    if (!body)
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    const employeeId = Number(body.employeeId);
    const month = Number(body.month);
    const year = Number(body.year);
    const paidDays = Number(body.paidDays);
    const lopDays = Number(body.lopDays);

    if (!Number.isFinite(employeeId) || employeeId <= 0)
      return NextResponse.json(
        { error: "Invalid employeeId" },
        { status: 400 },
      );
    if (
      !Number.isInteger(month) ||
      !(month >= 1 && month <= 12) ||
      !Number.isInteger(year) ||
      !(year >= 2000 && year <= 9999)
    )
      return NextResponse.json(
        { error: "Invalid month/year" },
        { status: 400 },
      );

    if (!(await canAccessSalaryEmployee(auth.access, employeeId)))
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const latest = await getSalaryStructureForMonth(employeeId, month, year);
    if (!latest) {
      return NextResponse.json(
        {
          operation_status: "blocked",
          error:
            "No salary setup applies to this month. Save a setup for this period.",
        },
        { status: 404 },
      );
    }

    if (latest.structure.payroll_package)
      return generateCtcPayslip(body as CtcPayslipRequest, auth.access);
    if (!latest.structure.agreed_breakup && !latest.structure.package_review)
      return NextResponse.json(
        {
          error:
            "This automatic salary setup needs review in CTC Management before a new payslip can be issued.",
        },
        { status: 409 },
      );

    const payrollRun = await getPayrollRunByMonthYear(month, year);
    if (payrollRun?.status === "locked" || payrollRun?.status === "approved") {
      return NextResponse.json(
        {
          operation_status: "blocked",
          error: "Payroll month is locked. Payslip regeneration is blocked.",
          user_message:
            "Payroll month is locked. Payslip regeneration is blocked.",
          hint: "Unlock payroll month from Payroll Control to regenerate.",
        },
        { status: 409 },
      );
    }

    const input = toCalcInputFromStructure(latest.structure);
    const fixedBreakup = Boolean(input.agreedBreakup || input.packageReview);
    if (
      body.actualNetPaid != null &&
      (!input.agreedBreakup ||
        typeof body.actualNetPaid !== "number" ||
        !Number.isFinite(body.actualNetPaid) ||
        body.actualNetPaid < 0 ||
        body.actualNetPaid > 100000000 ||
        Math.abs(
          Math.round(body.actualNetPaid * 100) / 100 - body.actualNetPaid,
        ) > 0.000001)
    ) {
      return NextResponse.json(
        {
          error:
            "Amount paid requires an agreed salary setup and a valid amount with at most two decimals.",
        },
        { status: 400 },
      );
    }
    const monthDays = getMonthDays(year, month);
    // Calculate the selected month once, rather than reusing saved partial-month inputs.
    input.salaryMonth = `${year}-${String(month).padStart(2, "0")}-01`;
    input.definedWorkDays =
      body.definedWorkDays == null ? monthDays : Number(body.definedWorkDays);
    input.totalPaidDays = monthDays;
    input.lopDays = 0;
    const paidDaysResolved =
      Number.isFinite(paidDays) && paidDays > 0
        ? paidDays
        : body.paidDays === 0
          ? 0
          : monthDays;
    const manualLopDays = body.lopDays == null ? 0 : lopDays;
    if (
      !Number.isFinite(paidDaysResolved) ||
      paidDaysResolved < 0 ||
      paidDaysResolved > input.definedWorkDays ||
      !Number.isFinite(input.definedWorkDays) ||
      input.definedWorkDays <= 0 ||
      input.definedWorkDays > monthDays ||
      !Number.isFinite(manualLopDays) ||
      manualLopDays < 0 ||
      (body.paidDays != null && (!Number.isFinite(paidDays) || paidDays < 0))
    ) {
      return NextResponse.json(
        {
          operation_status: "blocked",
          error: "Check month days, eligible days and absence days.",
          user_message: "Check month days, eligible days and absence days.",
        },
        { status: 400 },
      );
    }
    let leaveLopDays = 0;
    try {
      // In the simple flow the entered absence count is the complete total.
      if (!fixedBreakup)
        leaveLopDays = await getMonthlyApprovedLopDays(employeeId, year, month);
    } catch (error) {
      const code =
        typeof error === "object" && error && "code" in error
          ? String((error as { code?: unknown }).code || "")
          : "";
      if (code !== "42P01") throw error;
    }
    const totalLopDays = Math.max(0, manualLopDays + leaveLopDays);
    if (totalLopDays > paidDaysResolved) {
      return NextResponse.json(
        {
          operation_status: "blocked",
          error: "LOP days cannot exceed paid days for the selected month.",
          user_message:
            "LOP days cannot exceed paid days for the selected month.",
        },
        { status: 400 },
      );
    }

    let calc = await calculateSalaryStructure({
      ...input,
      totalPaidDays: fixedBreakup ? paidDaysResolved : input.definedWorkDays,
      lopDays: fixedBreakup ? totalLopDays : 0,
    });
    if (body.actualNetPaid != null)
      calc = reconcilePaidAmount(calc, body.actualNetPaid);
    const prorated = fixedBreakup
      ? {
          earnings: calc.earningsAnnual.map((item) => ({
            ...item,
            amountForMonth: item.amountForMonth ?? item.monthly,
          })),
          deductions: calc.deductionsAnnual.map((item) => ({
            ...item,
            amountForMonth: item.amountForMonth ?? item.monthly,
          })),
          grossMonthly: calc.grossMonthlySalary,
        }
      : applyPayslipProration(
          calc,
          input.definedWorkDays,
          input.definedWorkDays - paidDaysResolved,
        );
    const lopDeductionAmount = fixedBreakup
      ? 0
      : Math.round(
          (prorated.grossMonthly / Math.max(1, paidDaysResolved)) *
            totalLopDays *
            100,
        ) / 100;
    const deductionsWithLop = [
      ...prorated.deductions,
      ...(lopDeductionAmount > 0
        ? [
            {
              type: "deduction" as const,
              key: "lop_deduction",
              name: "LOP Deduction",
              annual: Math.round(lopDeductionAmount * 12 * 100) / 100,
              monthly: lopDeductionAmount,
              amountForMonth: lopDeductionAmount,
              sortOrder: 999,
            },
          ]
        : []),
    ];
    const totalDeductionsWithLop =
      Math.round(
        deductionsWithLop.reduce(
          (acc, item) => acc + Number(item.amountForMonth || 0),
          0,
        ) * 100,
      ) / 100;
    const netWithLop =
      Math.round((prorated.grossMonthly - totalDeductionsWithLop) * 100) / 100;
    const netSalaryWords = amountToRupeesWords(netWithLop);

    const previewHash = fingerprint({
      structure: latest.structure,
      calc,
      paidDaysResolved,
      totalLopDays,
      identity: await loadEmployeeSnapshot(
        employeeId,
        latest.structure,
        body.showPfDetails,
      ),
    });
    if (body.previewHash && body.previewHash !== previewHash)
      return NextResponse.json(
        { error: "Payroll inputs changed. Preview again." },
        { status: 409 },
      );
    if (body.preview)
      return NextResponse.json({
        previewHash,
        calculation: {
          ...calc,
          earningsAnnual: prorated.earnings,
          deductionsAnnual: deductionsWithLop.filter(
            (item) => item.amountForMonth || item.annual,
          ),
          grossMonthlySalary: prorated.grossMonthly,
          totalMonthlyDeductions: totalDeductionsWithLop,
          netMonthlySalary: netWithLop,
          netSalaryInWords: netSalaryWords,
          payable_days: paidDaysResolved - totalLopDays,
        },
      });

    const employeeSnapshot = await loadEmployeeSnapshot(
      employeeId,
      latest.structure,
      body.showPfDetails,
    );
    const employeeName = employeeSnapshot.employeeName;
    const monthLabel = new Date(Date.UTC(year, month - 1, 1)).toLocaleString(
      "en-IN",
      {
        month: "long",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      },
    );
    // An agreed TDS amount is a supplied payroll value, not an automatic tax estimate.
    const taxSheetSnapshot = fixedBreakup
      ? null
      : await buildTaxSheetSnapshot(
          prorated.grossMonthly,
          deductionsWithLop,
          input.taxRegime,
          month,
          monthLabel,
        );

    const pdfBytes = await buildPayslipPdf({
      companyName: "AASTHIX TALENT",
      monthLabel,
      employeeName,
      employeeCode: employeeSnapshot.employeeCode || "-",
      department: employeeSnapshot.department || "-",
      designation: employeeSnapshot.designation || "-",
      dateOfJoining: employeeSnapshot.dateOfJoining || "-",
      pan: employeeSnapshot.pan || "-",
      uanNumber: employeeSnapshot.uanNumber || "-",
      pfNumber: employeeSnapshot.pfNumber || "-",
      showPfDetails: employeeSnapshot.showPfDetails,
      bankAccountNumber: employeeSnapshot.bankAccountNumber || "-",
      workLocation: employeeSnapshot.workLocation || "-",
      paidDays: paidDaysResolved - totalLopDays,
      lopDays: totalLopDays,
      earnings: prorated.earnings,
      deductions: deductionsWithLop,
      grossSalary: prorated.grossMonthly,
      totalDeductions: totalDeductionsWithLop,
      netSalary: netWithLop,
      netSalaryInWords: netSalaryWords,
      taxSheetSnapshot,
      simple: fixedBreakup,
    });

    const payslipId = await withSalaryTransaction(async (query) => {
      const upsert = await query(
        `
      INSERT INTO payslips
      (employee_id, salary_structure_id, month, year, paid_days, lop_days, gross_monthly, total_deductions, net_salary, net_salary_words, tax_sheet_snapshot, pdf_blob, generated_at, created_by_user_id, created_at, employee_snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW(),$13,NOW(),$14::jsonb)
      ON CONFLICT (employee_id, year, month)
      DO UPDATE SET
        salary_structure_id = EXCLUDED.salary_structure_id,
        paid_days = EXCLUDED.paid_days,
        lop_days = EXCLUDED.lop_days,
        gross_monthly = EXCLUDED.gross_monthly,
        total_deductions = EXCLUDED.total_deductions,
        net_salary = EXCLUDED.net_salary,
        net_salary_words = EXCLUDED.net_salary_words,
        tax_sheet_snapshot = EXCLUDED.tax_sheet_snapshot,
        pdf_blob = EXCLUDED.pdf_blob,
        employee_snapshot = EXCLUDED.employee_snapshot,
        generated_at = NOW(),
        created_by_user_id = EXCLUDED.created_by_user_id
      RETURNING id
      `,
        [
          employeeId,
          Number(latest.structure.id),
          month,
          year,
          paidDaysResolved - totalLopDays,
          totalLopDays,
          prorated.grossMonthly,
          totalDeductionsWithLop,
          netWithLop,
          netSalaryWords,
          JSON.stringify(taxSheetSnapshot),
          pdfBytes,
          auth.access.user_id,
          JSON.stringify(employeeSnapshot),
        ],
      );
      const payslipId = Number(upsert.rows[0].id);
      await query(`DELETE FROM payslip_line_items WHERE payslip_id = $1`, [
        payslipId,
      ]);
      for (const row of [...prorated.earnings, ...deductionsWithLop]) {
        await query(
          `
        INSERT INTO payslip_line_items
        (payslip_id, item_class, name, annual_amount, monthly_amount, amount_for_month, sort_order)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        `,
          [
            payslipId,
            row.type,
            row.name,
            row.annual,
            row.monthly,
            row.amountForMonth || 0,
            row.sortOrder,
          ],
        );
      }
      if (
        (
          await query(
            "SELECT to_regclass('hrms_payroll_batch_items') AS present",
          )
        ).rows[0]?.present
      )
        await query(
          "UPDATE payslips SET calculation_snapshot=$2::jsonb WHERE id=$1",
          [
            payslipId,
            JSON.stringify({
              version: 0,
              legacy: true,
              hash: previewHash,
              calculation: calc,
            }),
          ],
        );
      return payslipId;
    });

    return NextResponse.json({
      operation_status: "success",
      user_message: "Payslip generated successfully.",
      payslipId,
      hash: previewHash,
      month,
      year,
      grossMonthly: prorated.grossMonthly,
      totalDeductions: totalDeductionsWithLop,
      netSalary: netWithLop,
      netSalaryWords,
      lop_days_applied: totalLopDays,
      lop_deduction_amount: lopDeductionAmount,
      tax_sheet_snapshot: taxSheetSnapshot,
    });
  } catch (error) {
    console.error("POST /api/payslips/generate failed:", error);
    return NextResponse.json(
      {
        operation_status: "error",
        error:
          error instanceof Error
            ? error.message
            : "Payslip generation failed. Please verify salary structure and template assets.",
        user_message:
          error instanceof Error
            ? error.message
            : "Payslip generation failed. Please verify salary structure and template assets.",
      },
      { status: 500 },
    );
  }
}
