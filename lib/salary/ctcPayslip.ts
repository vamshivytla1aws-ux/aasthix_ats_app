import { NextResponse } from "next/server";
import type { AuthAccess } from "@/lib/rbac";
import { canAccessSalaryEmployee } from "./access";
import { isHrmsSelfOnly } from "@/lib/hrms/accessRoles";
import {
  payrollTransaction,
  requireUnlocked,
  calculateStoredCtc,
  fingerprint,
} from "./ctcService";
import { loadEmployeeSnapshot } from "./employeeSnapshot";
import { buildPayslipPdf } from "@/lib/pdf/payslipExport";
import { getMonthDays } from "./monthDays";
export type CtcPayslipRequest = {
  employeeId: number;
  month: number;
  year: number;
  paidDays: number;
  lopDays: number;
  definedWorkDays?: number;
  preview?: boolean;
  daysConfirmed?: boolean;
  previewHash?: string;
  correctionReason?: string;
  showPfDetails?: boolean;
};
export async function generateCtcPayslip(
  body: CtcPayslipRequest,
  access: AuthAccess,
) {
  if (
    isHrmsSelfOnly(access.role) ||
    !access.permissions["salary.manage"] ||
    !(await canAccessSalaryEmployee(access, body.employeeId))
  )
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    if (
      (body as CtcPayslipRequest & { actualNetPaid?: unknown }).actualNetPaid !=
      null
    )
      throw new Error(
        "A reviewed CTC payslip cannot be overwritten with an amount paid. Use an approved correction; historical agreed offers retain their payment-adjustment flow.",
      );
    const response = await payrollTransaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock_shared(127934525,1)");
      if (
        !Number.isInteger(body.year) ||
        !Number.isInteger(body.month) ||
        body.month < 1 ||
        body.month > 12
      )
        throw new Error("Choose a valid salary month.");
      const month = `${body.year}-${String(body.month).padStart(2, "0")}`,
        calendarDays = getMonthDays(body.year, body.month),
        days = body.definedWorkDays ?? calendarDays;
      await requireUnlocked(month, db);
      const employee = (
        await db.query(
          "SELECT id,joining_date::text,is_active,employment_status FROM users WHERE id=$1 FOR NO KEY UPDATE",
          [body.employeeId],
        )
      ).rows[0];
      if (
        !employee?.is_active ||
        ["inactive", "resigned"].includes(employee.employment_status)
      )
        throw new Error("Employee is not active for new payslip generation.");
      if (
        body.daysConfirmed !== true ||
        !Number.isFinite(body.paidDays) ||
        !Number.isFinite(body.lopDays) ||
        body.lopDays < 0 ||
        body.lopDays > body.paidDays ||
        days > calendarDays
      )
        throw new Error("Confirm eligible days and absence days explicitly.");
      if (employee.joining_date && employee.joining_date.slice(0, 7) > month)
        throw new Error("Salary month is before joining.");
      if (
        employee.joining_date?.slice(0, 7) === month &&
        body.paidDays >
          calendarDays - Number(employee.joining_date.slice(8)) + 1
      )
        throw new Error(
          "Eligible days exceed the period after joining. Review the paid-day basis.",
        );
      const latest = (
        await db.query(
          "SELECT s.*,s.effective_from::text FROM salary_structures s WHERE s.employee_id=$1 AND s.effective_from<=$2::date ORDER BY s.effective_from DESC,s.created_at DESC,s.id DESC LIMIT 1",
          [body.employeeId, month + "-01"],
        )
      ).rows[0];
      if (!latest?.payroll_package)
        throw new Error("Save a reviewed CTC package for this month.");
      const calculated = await calculateStoredCtc(
        {
          employeeId: body.employeeId,
          salaryMonth: month + "-01",
          definedWorkDays: days,
          totalPaidDays: body.paidDays,
          lopDays: body.lopDays,
          payrollPackage: latest.payroll_package,
        },
        db,
      );
      const { calculation: calc, context, result } = calculated;
      if (context.policyRow.setup_facts_id) {
        const current = (
          await db.query(
            "SELECT id,facts FROM hrms_payroll_company_facts ORDER BY id DESC LIMIT 1",
          )
        ).rows[0];
        if (
          current &&
          Number(current.id) !== Number(context.policyRow.setup_facts_id) &&
          (context.policy.minimumWageCheck === "not_performed" ||
            !current.facts.minimumFrom ||
            month >= current.facts.minimumFrom)
        )
          throw new Error(
            "Company payroll facts changed. Review the employee details and approve a current package before generating another payslip.",
          );
      }
      const identity = {
        ...(await loadEmployeeSnapshot(
          body.employeeId,
          latest,
          context.profile.pfCovered ? body.showPfDetails : false,
        )),
        simple: true,
      };
      const snapshot = {
        version: 1,
        salaryStructureId: Number(latest.id),
        policyId: Number(context.policyRow.id),
        taxProfileVersionId: Number(context.taxRow.id),
        taxRules: context.rules,
        result,
        identity,
      };
      const hash = fingerprint(snapshot);
      if (body.preview)
        return {
          calculation: calc,
          previewHash: hash,
          identity,
          employerCosts: result.cost.benefits,
          taxComparison: result.comparison,
        };
      if (body.previewHash !== hash)
        throw new Error(
          "Salary, days, employee details or tax records changed. Preview again before generating.",
        );
      const prior = (
        await db.query(
          "SELECT * FROM payslips WHERE employee_id=$1 AND month=$2 AND year=$3 FOR UPDATE",
          [body.employeeId, body.month, body.year],
        )
      ).rows[0];
      if (prior?.calculation_snapshot?.hash === hash)
        return {
          payslipId: Number(prior.id),
          hash,
          operation_status: "success",
          user_message: "The identical payslip is already generated.",
        };
      if (
        (
          await db.query(
            "SELECT 1 FROM payslips WHERE employee_id=$1 AND make_date(year,month,1)>$2::date LIMIT 1",
            [body.employeeId, month + "-01"],
          )
        ).rowCount
      )
        throw new Error(
          "Later payslips already exist. HR must reconcile corrections in the next open payroll period.",
        );
      if (prior && String(body.correctionReason || "").trim().length < 8)
        throw new Error(
          "An issued payslip exists. Enter a correction reason to preserve it and issue a linked revision.",
        );
      const monthLabel = new Date(
        Date.UTC(body.year, body.month - 1, 1),
      ).toLocaleString("en-IN", {
        month: "long",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      });
      const pdf = await buildPayslipPdf({
        companyName: "AASTHIX TALENT",
        monthLabel,
        employeeName: identity.employeeName,
        employeeCode: identity.employeeCode,
        department: identity.department,
        designation: identity.designation,
        dateOfJoining: identity.dateOfJoining,
        workLocation: identity.workLocation,
        pan: identity.pan,
        uanNumber: identity.uanNumber,
        pfNumber: identity.pfNumber,
        showPfDetails: identity.showPfDetails,
        bankAccountNumber: identity.bankAccountNumber,
        paidDays: calc.payable_days,
        lopDays: body.lopDays,
        earnings: calc.earningsAnnual.map((c) => ({
          ...c,
          amountForMonth: c.amountForMonth ?? 0,
        })),
        deductions: calc.deductionsAnnual.map((c) => ({
          ...c,
          amountForMonth: c.amountForMonth ?? 0,
        })),
        grossSalary: calc.grossMonthlySalary,
        totalDeductions: calc.totalMonthlyDeductions,
        netSalary: calc.netMonthlySalary,
        netSalaryInWords: calc.netSalaryInWords,
        simple: true,
        taxSheetSnapshot: null,
      });
      if (prior) {
        await db.query(
          `INSERT INTO hrms_payslip_revisions(payslip_id,original_record,original_lines,pdf_blob,reason,revised_by)
      SELECT p.id,to_jsonb(p)-'pdf_blob',COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM payslip_line_items l WHERE l.payslip_id=p.id),'[]'::jsonb),p.pdf_blob,$2,$3 FROM payslips p WHERE p.id=$1`,
          [prior.id, body.correctionReason, access.user_id],
        );
      }
      const row = (
        await db.query(
          `INSERT INTO payslips(employee_id,salary_structure_id,month,year,paid_days,lop_days,gross_monthly,total_deductions,net_salary,net_salary_words,pdf_blob,created_by_user_id,employee_snapshot,calculation_snapshot)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb)
    ON CONFLICT(employee_id,year,month) DO UPDATE SET salary_structure_id=EXCLUDED.salary_structure_id,paid_days=EXCLUDED.paid_days,lop_days=EXCLUDED.lop_days,gross_monthly=EXCLUDED.gross_monthly,total_deductions=EXCLUDED.total_deductions,net_salary=EXCLUDED.net_salary,net_salary_words=EXCLUDED.net_salary_words,pdf_blob=EXCLUDED.pdf_blob,employee_snapshot=EXCLUDED.employee_snapshot,calculation_snapshot=EXCLUDED.calculation_snapshot,tax_sheet_snapshot=NULL,created_by_user_id=EXCLUDED.created_by_user_id,generated_at=NOW() RETURNING id`,
          [
            body.employeeId,
            latest.id,
            body.month,
            body.year,
            calc.payable_days,
            body.lopDays,
            calc.grossMonthlySalary,
            calc.totalMonthlyDeductions,
            calc.netMonthlySalary,
            calc.netSalaryInWords,
            pdf,
            access.user_id,
            JSON.stringify(identity),
            JSON.stringify({ ...snapshot, hash }),
          ],
        )
      ).rows[0];
      await db.query("DELETE FROM payslip_line_items WHERE payslip_id=$1", [
        row.id,
      ]);
      for (const c of [...calc.earningsAnnual, ...calc.deductionsAnnual])
        await db.query(
          "INSERT INTO payslip_line_items(payslip_id,item_class,name,annual_amount,monthly_amount,amount_for_month,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [
            row.id,
            c.type,
            c.name,
            c.annual,
            c.monthly,
            c.amountForMonth ?? 0,
            c.sortOrder,
          ],
        );
      await db.query(
        "INSERT INTO app_audit_events(actor_user_id,action,metadata) VALUES($1,'hrms.payslip.ctc_generated',$2::jsonb)",
        [
          access.user_id,
          JSON.stringify({
            payslipId: row.id,
            employeeId: body.employeeId,
            hash,
            revised: Boolean(prior),
          }),
        ],
      );
      return {
        payslipId: Number(row.id),
        hash,
        operation_status: "success",
        user_message: "Payslip generated with approved CTC and tax records.",
        netSalary: calc.netMonthlySalary,
      };
    });
    return NextResponse.json(response);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Unable to generate payslip." },
      { status: 409 },
    );
  }
}
