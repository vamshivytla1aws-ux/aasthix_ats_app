import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import {
  canAccessSalaryEmployee,
  isReportingManager,
} from "@/lib/salary/access";
import {
  estimateCtc,
  saveCtc,
  payrollTransaction,
  type CtcRequest,
} from "@/lib/salary/ctcService";
import {
  policySchema,
  taxProfileSchema,
  validateMonth,
} from "@/lib/salary/ctcTypes";
import { writeAuditLog } from "@/lib/auditLog";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requirePermission("salary.manage");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const employeeId = Number(
    new URL(request.url).searchParams.get("employeeId") || 0,
  );
  if (employeeId && !(await canAccessSalaryEmployee(auth.access, employeeId)))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const [employees, templates, policies, taxRules, profiles, history] =
    await Promise.all([
      query(
        "SELECT id,full_name,employee_code,joining_date::text FROM users WHERE COALESCE(is_active,true)=true AND COALESCE(employment_status,'active') NOT IN ('inactive','resigned')" +
          (isReportingManager(auth.access)
            ? " AND reporting_manager_user_id=$1"
            : "") +
          " ORDER BY lower(full_name)",
        isReportingManager(auth.access) ? [auth.access.user_id] : [],
      ),
      query(
        "SELECT * FROM hrms_salary_templates WHERE active=true ORDER BY amount,id",
      ),
      query(
        "SELECT *,effective_from::text,effective_to::text FROM hrms_payroll_policy_versions ORDER BY id DESC",
      ),
      query(
        "SELECT * FROM hrms_payroll_tax_rules ORDER BY financial_year,regime,version DESC",
      ),
      employeeId
        ? query(
            "SELECT * FROM hrms_employee_tax_versions WHERE employee_id=$1 ORDER BY id DESC",
            [employeeId],
          )
        : Promise.resolve({ rows: [] }),
      employeeId
        ? query(
            "SELECT id,effective_from::text,ctc_annual,payroll_package,agreed_breakup,package_review,pan,uan_number,pf_number,bank_account_number FROM salary_structures WHERE employee_id=$1 ORDER BY effective_from DESC,id DESC",
            [employeeId],
          )
        : Promise.resolve({ rows: [] }),
    ]);
  return NextResponse.json({
    employeeId,
    employees: employees.rows,
    templates: templates.rows,
    policies: policies.rows,
    taxRules: taxRules.rows,
    profiles: profiles.rows,
    history: history.rows,
    canApproveCompany:
      auth.access.role === "workspace_owner" || auth.access.role === "admin",
  });
}
export async function POST(request: Request) {
  const auth = await requirePermission("salary.manage");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const body = await request.json(),
      action = String(body.action || "");
    if (
      ["policy", "approveTax", "template"].includes(action) &&
      !["workspace_owner", "admin"].includes(auth.access.role)
    )
      return NextResponse.json(
        { error: "Company payroll approvals require owner/admin access." },
        { status: 403 },
      );
    if (
      ["estimate", "save", "profile"].includes(action) &&
      (!Number.isSafeInteger(body.employeeId) ||
        body.employeeId <= 0 ||
        !(await canAccessSalaryEmployee(auth.access, body.employeeId)))
    )
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    let result: unknown;
    if (action === "estimate" || action === "save") {
      const input = body as CtcRequest;
      if (action === "save" && body.confirmed !== true)
        throw new Error("Confirm the complete CTC breakup and company budget.");
      if (action === "estimate") {
        const estimate = await estimateCtc(input);
        result = { quote: estimate.quote, previewHash: estimate.previewHash };
      } else result = await saveCtc(input, auth.access.user_id);
    } else if (action === "profile") {
      if (body.confirmed !== true || !String(body.proofReference || "").trim())
        throw new Error(
          "Confirm coverage and declarations, with a proof/reference note.",
        );
      if (!/^FY 20\d\d-\d{2}$/.test(body.financialYear))
        throw new Error("Choose a financial year.");
      const details = taxProfileSchema.parse(body.details);
      result = await payrollTransaction(async (db) => {
        await db.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", [
          body.employeeId,
        ]);
        return (
          await db.query(
            "INSERT INTO hrms_employee_tax_versions(employee_id,financial_year,details,proof_reference,approved_by) VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id",
            [
              body.employeeId,
              body.financialYear,
              JSON.stringify(details),
              String(body.proofReference).trim(),
              auth.access.user_id,
            ],
          )
        ).rows[0];
      });
    } else if (action === "policy") {
      if (
        body.confirmed !== true ||
        !String(body.sources || "").trim() ||
        !String(body.name || "").trim() ||
        !String(body.state || "").trim() ||
        !String(body.category || "").trim()
      )
        throw new Error(
          "Complete company policy, state/category, source references and approval.",
        );
      const rules = policySchema.parse(body.rules);
      validateMonth(String(body.from).slice(0, 7));
      validateMonth(String(body.to).slice(0, 7));
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(body.from) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(body.to) ||
        body.from > body.to
      )
        throw new Error("Enter valid policy dates.");
      if (
        rules.employeePfPercent > 20 ||
        rules.employerPfPercent > 20 ||
        rules.employeeEsiPercent > 10 ||
        rules.employerEsiPercent > 10 ||
        rules.wageFloorPercent < 50
      )
        throw new Error("Review statutory rates and wage floor.");
      const row = await query(
        "INSERT INTO hrms_payroll_policy_versions(name,state_code,wage_category,effective_from,effective_to,rules,source_references,approved_by) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING id",
        [
          body.name,
          body.state,
          body.category,
          body.from,
          body.to,
          JSON.stringify(rules),
          body.sources,
          auth.access.user_id,
        ],
      );
      result = { id: row.rows[0].id };
    } else if (action === "approveTax") {
      if (body.confirmed !== true || String(body.note || "").trim().length < 8)
        throw new Error(
          "Record verification against official tax-year rules and calculation benchmarks.",
        );
      const row = await query(
        "UPDATE hrms_payroll_tax_rules SET approved_by=$1,approval_note=$2,approved_at=NOW() WHERE id=$3 AND approved_at IS NULL RETURNING id",
        [auth.access.user_id, body.note, body.id],
      );
      if (!row.rowCount)
        throw new Error("Choose an unapproved tax rule version.");
      result = { id: row.rows[0].id };
    } else if (action === "template") {
      if (
        !["annual_ctc", "monthly_ctc", "monthly_gross", "monthly_net"].includes(
          body.basis,
        ) ||
        !Number.isFinite(body.amount) ||
        body.amount <= 0 ||
        body.amount > (body.basis === "annual_ctc" ? 10_000_000 : 833333) ||
        !String(body.name || "").trim()
      )
        throw new Error("Enter a valid template name, amount and input type.");
      result = await payrollTransaction(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          body.name,
        ]);
        const version = Number(
          (
            await db.query(
              "SELECT COALESCE(max(version),0)+1 AS version FROM hrms_salary_templates WHERE name=$1",
              [body.name],
            )
          ).rows[0].version,
        );
        return (
          await db.query(
            "INSERT INTO hrms_salary_templates(name,version,input_basis,amount,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id",
            [body.name, version, body.basis, body.amount, auth.access.user_id],
          )
        ).rows[0];
      });
    } else throw new Error("Choose a payroll action.");
    if (action !== "estimate")
      await writeAuditLog({
        actorUserId: auth.access.user_id,
        action: "hrms.ctc." + action,
        metadata: { employeeId: body.employeeId ?? null, result },
      });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json(
      {
        error:
          e instanceof Error ? e.message : "Unable to complete payroll setup.",
      },
      { status: 400 },
    );
  }
}
