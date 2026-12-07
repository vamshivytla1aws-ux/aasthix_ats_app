import { createHash } from "node:crypto";
import { pool, query } from "@/lib/db";
import type { PoolClient } from "pg";
import {
  calculateCtcMonth,
  monthCosts,
  quoteCtc,
  toSalaryCalculation,
  type Ytd,
} from "./ctcCalculator";
import {
  fiscalYear,
  policySchema,
  taxProfileSchema,
  validateMonth,
  round,
  type StoredCtcPackage,
  type PackageBasis,
} from "./ctcTypes";
type Query = typeof query;
export const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export async function payrollTransaction<T>(
  fn: (db: PoolClient) => Promise<T>,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
function q(db?: PoolClient): Query {
  return db
    ? async (sql, params) => {
        const r = await db.query(sql, params);
        return { ...r, rowCount: r.rowCount ?? 0 };
      }
    : query;
}
export async function requireUnlocked(month: string, db?: PoolClient) {
  const sql = q(db);
  const [year, number] = validateMonth(month).split("-").map(Number);
  if (db)
    await db.query("SELECT pg_advisory_xact_lock(127934524,$1)", [
      year * 100 + number,
    ]);
  const row = (
    await sql(
      "SELECT status FROM payroll_runs WHERE month=$1 AND year=$2" +
        (db ? " FOR UPDATE" : ""),
      [number, year],
    )
  ).rows[0];
  if (row?.status === "locked" || row?.status === "approved")
    throw new Error(
      "This payroll period is approved or locked. Authorised HR must reopen it before changes.",
    );
}
export async function loadCtcContext(
  employeeId: number,
  policyId: number,
  month: string,
  db?: PoolClient,
) {
  validateMonth(month);
  const sql = q(db),
    fy = fiscalYear(month),
    first = month + "-01";
  let policyRow = (
    await sql(
      "SELECT *,effective_from::text,effective_to::text FROM hrms_payroll_policy_versions WHERE id=$1",
      [policyId],
    )
  ).rows[0];
  const last = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0),
  )
    .toISOString()
    .slice(0, 10);
  if (
    policyRow?.setup_facts_id &&
    (policyRow.effective_from > first || policyRow.effective_to < last)
  ) {
    policyRow = (
      await sql(
        "SELECT *,effective_from::text,effective_to::text FROM hrms_payroll_policy_versions WHERE setup_facts_id=$1 AND effective_from=$2::date AND COALESCE(rules->>'minimumWageCheck','configured')=$3 ORDER BY id DESC LIMIT 1",
        [
          policyRow.setup_facts_id,
          first,
          policyRow.rules.minimumWageCheck ?? "configured",
        ],
      )
    ).rows[0];
  }
  if (
    !policyRow ||
    policyRow.effective_from > first ||
    policyRow.effective_to < last
  )
    throw new Error(
      "A verified company policy must cover the complete selected month.",
    );
  const employee = (
    await sql(
      "SELECT id,full_name,employee_code,joining_date::text,employment_status,is_active FROM users WHERE id=$1",
      [employeeId],
    )
  ).rows[0];
  if (!employee) throw new Error("Employee not found.");
  const taxRow = (
    await sql(
      "SELECT * FROM hrms_employee_tax_versions WHERE employee_id=$1 AND financial_year=$2 ORDER BY id DESC LIMIT 1",
      [employeeId, fy],
    )
  ).rows[0];
  if (!taxRow)
    throw new Error(
      "HR must approve this employee’s coverage, tax choice and declarations for " +
        fy +
        ".",
    );
  const policy = policySchema.parse(policyRow.rules),
    profile = taxProfileSchema.parse(taxRow.details);
  if (month === "2026-09" && profile.pfCovered && !policy.transitionApproved)
    throw new Error(
      "September 2026 requires reviewed PF transition instructions.",
    );
  if (profile.pfCovered && month >= "2026-10" && policy.pfCeiling < 25000)
    throw new Error(
      "Review the PF ceiling for this month. The saved policy still uses the earlier ceiling.",
    );
  if (profile.pfCovered && month <= "2026-08" && policy.pfCeiling !== 15000)
    throw new Error(
      "Review the historical PF ceiling; a later ceiling cannot be silently applied.",
    );
  const rules = (
    await sql(
      "SELECT id,financial_year,regime,version,act_reference,source_reference,approved_at FROM hrms_payroll_tax_rules WHERE financial_year=$1 AND approved_at IS NOT NULL ORDER BY regime,version DESC",
      [fy],
    )
  ).rows;
  if (
    !["new_regime", "old_regime"].every((r) =>
      rules.some((rule) => rule.regime === r),
    )
  )
    throw new Error(
      "Finance/HR must approve both tax-regime rule sets for " + fy + ".",
    );
  const start = Number(fy.slice(3, 7));
  if (
    profile.openingThroughMonth >= month ||
    profile.openingThroughMonth < `${start}-03`
  )
    throw new Error(
      "Opening payroll must end before the selected month, within this financial year or its preceding March.",
    );
  const prior = (
    await sql(
      `SELECT p.gross_monthly,p.month,p.year,p.calculation_snapshot,
  COALESCE((SELECT sum(l.amount_for_month) FROM payslip_line_items l WHERE l.payslip_id=p.id AND l.item_class='deduction' AND lower(l.name)='tds'),0) AS tds,
  COALESCE((SELECT sum(l.amount_for_month) FROM payslip_line_items l WHERE l.payslip_id=p.id AND l.item_class='deduction' AND lower(l.name)='employee pf'),0) AS employee_pf,
  COALESCE((SELECT sum(l.amount_for_month) FROM payslip_line_items l WHERE l.payslip_id=p.id AND l.item_class='deduction' AND lower(l.name)='professional tax'),0) AS pt
  FROM payslips p WHERE p.employee_id=$1 AND make_date(p.year,p.month,1)>=$2::date AND make_date(p.year,p.month,1)<$3::date ORDER BY p.year,p.month`,
      [employeeId, `${start}-04-01`, first],
    )
  ).rows;
  if (
    prior.some(
      (r) =>
        `${r.year}-${String(r.month).padStart(2, "0")}` <=
        profile.openingThroughMonth,
    )
  )
    throw new Error(
      "Opening payroll overlaps issued payslips. Reconcile the opening period to avoid double-counting.",
    );
  const ytd: Ytd = {
    gross: profile.openingGross,
    tds: profile.openingTds,
    employeePf: profile.openingEmployeePf,
    professionalTax: profile.openingProfessionalTax,
    hraExemption: profile.openingHraExemption,
  };
  for (const row of prior) {
    ytd.gross += Number(row.gross_monthly);
    ytd.tds += Number(row.tds);
    ytd.employeePf += Number(row.employee_pf);
    ytd.professionalTax += Number(row.pt);
    ytd.hraExemption += Number(
      row.calculation_snapshot?.result?.hraExemption || 0,
    );
  }
  if (
    profile.regime === "old_regime" &&
    prior.some((r) => !r.calculation_snapshot) &&
    profile.rentMonthly > 0
  )
    throw new Error(
      "Historical HRA exemptions need HR reconciliation before automatic old-regime TDS.",
    );
  const future = (
    await sql(
      "SELECT effective_from::text,payroll_package FROM salary_structures WHERE employee_id=$1 AND effective_from>$2::date AND effective_from<$3::date ORDER BY effective_from,id",
      [employeeId, first, `${start + 1}-04-01`],
    )
  ).rows;
  ytd.futureGross = ytd.futurePf = ytd.futurePt = ytd.futureHra = 0;
  ytd.futureDefaultMonths = 0;
  ytd.futureDefaultDates = [];
  for (
    let offset = ((Number(month.slice(5)) + 8) % 12) + 1;
    offset < 12;
    offset++
  ) {
    const futureMonth = `${offset < 9 ? start : start + 1}-${String(((offset + 3) % 12) + 1).padStart(2, "0")}`;
    const revision = future
      .filter((r) => r.effective_from <= futureMonth + "-01")
      .at(-1);
    if (!revision) {
      ytd.futureDefaultMonths++;
      ytd.futureDefaultDates.push(futureMonth);
      continue;
    }
    if (!revision.payroll_package)
      throw new Error(
        "A future legacy salary revision needs review before projected TDS can be calculated.",
      );
    const futurePolicy = (
      await sql("SELECT rules FROM hrms_payroll_policy_versions WHERE id=$1", [
        revision.payroll_package.policyId,
      ])
    ).rows[0];
    if (!futurePolicy) throw new Error("Future salary policy not found.");
    const costs = monthCosts(
      Number(revision.payroll_package.grossMonthly),
      policySchema.parse(futurePolicy.rules),
      profile,
      futureMonth,
      30,
      30,
    );
    ytd.futureGross += costs.gross;
    ytd.futurePf += costs.employeePf;
    ytd.futurePt += costs.professionalTax;
    ytd.futureHra += Math.max(
      0,
      Math.min(
        costs.hra,
        profile.rentMonthly - costs.basic * 0.1,
        costs.basic * (profile.hraMetro ? 0.5 : 0.4),
      ),
    );
  }
  return { policyRow, policy, taxRow, profile, rules, employee, ytd, fy };
}
export type CtcRequest = {
  companyFactsId?: number;
  employeeId: number;
  policyId: number;
  month: string;
  basis: PackageBasis;
  amount: number;
  templateId?: number | null;
  previewHash?: string;
  identifiers?: {
    pan?: string;
    uanNumber?: string;
    pfNumber?: string;
    bankAccountNumber?: string;
  };
};
export async function estimateCtc(request: CtcRequest, db?: PoolClient) {
  if (request.identifiers) {
    for (const [key, value] of Object.entries(request.identifiers))
      if (
        !["pan", "uanNumber", "pfNumber", "bankAccountNumber"].includes(key) ||
        typeof value !== "string" ||
        value.length > 80
      )
        throw new Error("Check optional payroll identifiers.");
    if (
      request.identifiers.pan &&
      !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(request.identifiers.pan)
    )
      throw new Error("Enter a valid PAN or leave it blank.");
    if (
      request.identifiers.uanNumber &&
      !/^\d{1,20}$/.test(request.identifiers.uanNumber)
    )
      throw new Error("UAN must contain only digits.");
  }
  const context = await loadCtcContext(
    request.employeeId,
    request.policyId,
    request.month,
    db,
  );
  const quote = quoteCtc(
    request.basis,
    request.amount,
    context.policy,
    context.profile,
    request.month,
    context.ytd,
  );
  const previewHash = fingerprint({
    request: {
      employeeId: request.employeeId,
      policyId: request.policyId,
      month: request.month,
      basis: request.basis,
      amount: request.amount,
      templateId: request.templateId ?? null,
      identifiers: request.identifiers ?? null,
    },
    policyId: context.policyRow.id,
    taxId: context.taxRow.id,
    rules: context.rules,
    ytd: context.ytd,
    quote,
  });
  return { quote, previewHash, context };
}
export async function saveCtc(request: CtcRequest, actor: number) {
  return payrollTransaction(async (db) => {
    if (request.companyFactsId) {
      await db.query("SELECT pg_advisory_xact_lock(127934525,1)");
      const current = (
        await db.query(
          "SELECT id FROM hrms_payroll_company_facts ORDER BY id DESC LIMIT 1",
        )
      ).rows[0];
      if (Number(current?.id) !== request.companyFactsId)
        throw new Error(
          "Company settings changed. Preview again before saving.",
        );
    }
    await requireUnlocked(request.month, db);
    await db.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", [
      request.employeeId,
    ]);
    const estimate = await estimateCtc(request, db);
    if (request.previewHash !== estimate.previewHash)
      throw new Error(
        "Salary inputs or payroll records changed. Preview again before saving.",
      );
    const { quote, context } = estimate;
    if (
      !context.employee.is_active ||
      ["inactive", "resigned"].includes(context.employee.employment_status)
    )
      throw new Error("Reactivate the employee before saving a new package.");
    if (
      request.templateId &&
      !(
        await db.query(
          "SELECT 1 FROM hrms_salary_templates WHERE id=$1 AND active=true",
          [request.templateId],
        )
      ).rowCount
    )
      throw new Error("Template is no longer active.");
    const existing = (
      await db.query(
        "SELECT id,payroll_package FROM salary_structures WHERE employee_id=$1 AND effective_from=$2::date ORDER BY id DESC LIMIT 1",
        [request.employeeId, request.month + "-01"],
      )
    ).rows[0];
    if (existing?.payroll_package?.previewHash === estimate.previewHash)
      return { salaryStructureId: Number(existing.id), quote };
    const payload = {
      version: 1,
      basis: request.basis,
      amount: request.amount,
      grossMonthly: quote.grossMonthly,
      ctcAnnual: quote.ctcAnnual,
      policyId: request.policyId,
      templateId: request.templateId ?? null,
      quote,
      previewHash: estimate.previewHash,
      approvedBy: actor,
      pfEnabled: context.profile.pfCovered,
      employeeName: context.employee.full_name,
      employeeCode: context.employee.employee_code,
    };
    const priorIdentity =
      (
        await db.query(
          "SELECT pan,uan_number,pf_number,bank_account_number FROM salary_structures WHERE employee_id=$1 ORDER BY effective_from DESC,id DESC LIMIT 1",
          [request.employeeId],
        )
      ).rows[0] || {};
    const result = await db.query(
      `INSERT INTO salary_structures(employee_id,employee_code,ctc_annual,salary_month,effective_from,defined_work_days,total_paid_days,lop_days,tax_regime,payroll_package,created_by_user_id,pan,uan_number,pf_number,bank_account_number)
   VALUES($1,$2,$3,$4,$4,30,30,0,$5,$6::jsonb,$7,$8,$9,$10,$11) RETURNING id`,
      [
        request.employeeId,
        context.employee.employee_code || "",
        quote.ctcAnnual,
        request.month + "-01",
        context.profile.regime,
        JSON.stringify(payload),
        actor,
        request.identifiers?.pan === undefined
          ? (priorIdentity.pan ?? null)
          : request.identifiers.pan || null,
        request.identifiers?.uanNumber === undefined
          ? (priorIdentity.uan_number ?? null)
          : request.identifiers.uanNumber || null,
        request.identifiers?.pfNumber === undefined
          ? (priorIdentity.pf_number ?? null)
          : request.identifiers.pfNumber || null,
        request.identifiers?.bankAccountNumber === undefined
          ? (priorIdentity.bank_account_number ?? null)
          : request.identifiers.bankAccountNumber || null,
      ],
    );
    const salaryStructureId = Number(result.rows[0].id),
      calculation = toSalaryCalculation(quote, quote.ctcAnnual);
    for (const c of [
      ...calculation.earningsAnnual,
      ...calculation.deductionsAnnual,
    ])
      await db.query(
        "INSERT INTO salary_components(salary_structure_id,component_class,name,component_code,calculation_type,annual_amount,monthly_amount,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          salaryStructureId,
          c.type,
          c.name,
          c.key,
          "formula",
          c.annual,
          c.monthly,
          c.sortOrder,
        ],
      );
    await db.query(
      "INSERT INTO app_audit_events(actor_user_id,action,metadata) VALUES($1,'hrms.ctc.approved',$2::jsonb)",
      [
        actor,
        JSON.stringify({
          employeeId: request.employeeId,
          salaryStructureId,
          policyId: request.policyId,
          taxVersionId: context.taxRow.id,
        }),
      ],
    );
    return { salaryStructureId, quote };
  });
}
export async function calculateStoredCtc(
  input: {
    employeeId: number;
    salaryMonth: string;
    definedWorkDays: number;
    totalPaidDays: number;
    lopDays: number;
    payrollPackage: StoredCtcPackage;
  },
  db?: PoolClient,
) {
  const month = input.salaryMonth.slice(0, 7),
    context = await loadCtcContext(
      input.employeeId,
      input.payrollPackage.policyId,
      month,
      db,
    );
  const paid = input.totalPaidDays - input.lopDays;
  const result = calculateCtcMonth(
    input.payrollPackage.grossMonthly,
    context.policy,
    context.profile,
    month,
    input.definedWorkDays,
    paid,
    context.ytd,
  );
  const full = monthCosts(
    input.payrollPackage.grossMonthly,
    context.policy,
    context.profile,
    month,
    input.definedWorkDays,
    input.definedWorkDays,
  );
  if (full.companyCost * 12 > input.payrollPackage.ctcAnnual + 0.13)
    throw new Error(
      "Employer costs exceed the approved CTC. HR must review a revised package.",
    );
  return {
    result,
    calculation: toSalaryCalculation(result, input.payrollPackage.ctcAnnual),
    context,
  };
}
