import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { query } from "@/lib/db";
import { GET as salarySetup } from "@/app/api/hrms/ctc/route";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import {
  getCompanyFacts,
  recordCompanyFacts,
  recordEmployeeFacts,
  previewSimpleSalary,
  saveSalaryDraft,
  approveSimpleSalary,
} from "@/lib/salary/simpleService";
import { SIMPLE_RULE_VERSION, RULE_SOURCES } from "@/lib/salary/simpleRules";
import { toSalaryCalculation } from "@/lib/salary/ctcCalculator";
import { loadEmployeeSnapshot } from "@/lib/salary/employeeSnapshot";
import { buildPayslipPdf } from "@/lib/pdf/payslipExport";
import { getMonthDays } from "@/lib/salary/monthDays";
import { writeAuditLog } from "@/lib/auditLog";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const response = await salarySetup(request);
  if (!response.ok) return response;
  const data = await response.json();
  const [company, drafts] = await Promise.all([
    getCompanyFacts(),
    data.employeeId
      ? query(
          "SELECT id,effective_month::text,input,preview,created_at FROM hrms_salary_drafts WHERE employee_id=$1 ORDER BY id DESC LIMIT 30",
          [data.employeeId],
        )
      : Promise.resolve({ rows: [] }),
  ]);
  return NextResponse.json(
    {
      ...data,
      company,
      drafts: drafts.rows,
      ruleVersion: SIMPLE_RULE_VERSION,
      ruleSources: RULE_SOURCES,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
export async function POST(request: Request) {
  const auth = await requirePermission("salary.manage");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const body = await request.json();
    const action = String(body.action || "");
    let result: unknown;
    if (action === "company") {
      if (!["workspace_owner", "admin"].includes(auth.access.role))
        return NextResponse.json(
          { error: "Only the owner/admin can change company settings." },
          { status: 403 },
        );
      if (body.confirmed !== true)
        throw new Error("Confirm the company facts before saving.");
      result = await recordCompanyFacts(body.facts, auth.access.user_id);
    } else {
      const id = body.input?.employeeId ?? body.employeeId;
      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        !(await canAccessSalaryEmployee(auth.access, id))
      )
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      if (action === "preview") result = await previewSimpleSalary(body.input);
      else if (action === "draft")
        result = await saveSalaryDraft(body.input, auth.access.user_id);
      else if (action === "employee") {
        if (body.confirmed !== true)
          throw new Error(
            "Confirm the employee facts and recorded company payroll.",
          );
        result = await recordEmployeeFacts(
          id,
          body.month,
          body.facts,
          auth.access.user_id,
        );
      } else if (action === "approve") {
        if (body.confirmed !== true)
          throw new Error("Review and approve the salary breakup.");
        result = await approveSimpleSalary(
          body.input,
          body.previewHash,
          auth.access.user_id,
        );
      } else if (action === "pdf") {
        const preview = await previewSimpleSalary(body.input);
        if (!preview.quote) throw new Error(preview.pending.join(" "));
        const calc = toSalaryCalculation(
          preview.quote,
          preview.quote.ctcAnnual,
        );
        const identity = await loadEmployeeSnapshot(
          id,
          {
            ...((
              await query(
                "SELECT pan,uan_number,pf_number,bank_account_number FROM salary_structures WHERE employee_id=$1 ORDER BY effective_from DESC,id DESC LIMIT 1",
                [id],
              )
            ).rows[0] ?? {}),
            ...(preview.input.identifiers?.pan === undefined
              ? {}
              : { pan: preview.input.identifiers.pan }),
            ...(preview.input.identifiers?.bankAccountNumber === undefined
              ? {}
              : {
                  bank_account_number:
                    preview.input.identifiers.bankAccountNumber,
                }),
            ...(preview.input.identifiers?.uanNumber === undefined
              ? {}
              : { uan_number: preview.input.identifiers.uanNumber }),
            ...(preview.input.identifiers?.pfNumber === undefined
              ? {}
              : { pf_number: preview.input.identifiers.pfNumber }),
          },
          preview.quote.cost.employeePf === 0 ? false : body.showPfDetails,
        );
        const [year, m] = preview.input.month.split("-").map(Number);
        const pdf = await buildPayslipPdf({
          companyName: "AASTHIX TALENT",
          monthLabel: new Date(Date.UTC(year, m - 1, 1)).toLocaleString(
            "en-IN",
            { month: "long", year: "numeric", timeZone: "Asia/Kolkata" },
          ),
          ...identity,
          paidDays: getMonthDays(year, m),
          lopDays: 0,
          earnings: calc.earningsAnnual.map((c) => ({
            ...c,
            amountForMonth: c.amountForMonth ?? c.monthly,
          })),
          deductions: calc.deductionsAnnual.map((c) => ({
            ...c,
            amountForMonth: c.amountForMonth ?? c.monthly,
          })),
          grossSalary: calc.grossMonthlySalary,
          totalDeductions: calc.totalMonthlyDeductions,
          netSalary: calc.netMonthlySalary,
          netSalaryInWords: calc.netSalaryInWords,
          simple: true,
          draft: true,
        });
        return new NextResponse(new Uint8Array(pdf), {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="salary-preview-${id}-${preview.input.month}.pdf"`,
            "Cache-Control": "private, no-store",
          },
        });
      } else throw new Error("Choose a salary action.");
    }
    if (!["preview", "pdf"].includes(action))
      await writeAuditLog({
        actorUserId: auth.access.user_id,
        action: "hrms.payroll.simple." + action,
        metadata: {
          employeeId: body.input?.employeeId ?? body.employeeId ?? null,
        },
      });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Unable to process salary." },
      { status: 400 },
    );
  }
}
