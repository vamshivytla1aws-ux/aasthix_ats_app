import { query } from "@/lib/db";
import {
  payrollTransaction,
  estimateCtc,
  saveCtc,
  requireUnlocked,
} from "./ctcService";
import { quoteCtc } from "./ctcCalculator";
import { fiscalYear, taxProfileSchema } from "./ctcTypes";
import {
  companyFactsSchema,
  simpleInputSchema,
  employeeFactsSchema,
  companyBlockers,
  managedPolicy,
  managedProfile,
  SIMPLE_RULE_VERSION,
  RULE_SOURCES,
  type CompanyFacts,
} from "./simpleRules";
import type { PoolClient } from "pg";
const monthLast = (m: string) =>
  new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0))
    .toISOString()
    .slice(0, 10);
export async function getCompanyFacts() {
  return (
    (
      await query(
        "SELECT * FROM hrms_payroll_company_facts ORDER BY id DESC LIMIT 1",
      )
    ).rows[0] ?? null
  );
}
async function publishTaxRules(db: PoolClient) {
  // Only the application-maintained, tested rule version is published. Never approve arbitrary/custom versions.
  await db.query(
    "UPDATE hrms_payroll_tax_rules SET approved_at=NOW(),approval_note=$1 WHERE approved_at IS NULL AND version=1 AND financial_year IN ('FY 2025-26','FY 2026-27') AND regime IN ('new_regime','old_regime')",
    [
      `Application-maintained ${SIMPLE_RULE_VERSION}. Published salary arithmetic and benchmark tests; not a CA certification. ${RULE_SOURCES.join(" ")}`,
    ],
  );
}
export async function recordCompanyFacts(value: unknown, actor: number) {
  const facts = companyFactsSchema.parse(value);
  return payrollTransaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(127934525,1)");
    const current = (
      await db.query(
        "SELECT *,facts=$1::jsonb AS unchanged FROM hrms_payroll_company_facts ORDER BY id DESC LIMIT 1",
        [JSON.stringify(facts)],
      )
    ).rows[0];
    if (current?.unchanged) return current;
    const row = (
      await db.query(
        "INSERT INTO hrms_payroll_company_facts(facts,recorded_by)VALUES($1::jsonb,$2)RETURNING *",
        [JSON.stringify(facts), actor],
      )
    ).rows[0];
    await publishTaxRules(db);
    if (facts.minimumFrom && facts.minimumThrough) {
      let m = facts.minimumFrom;
      let count = 0;
      while (m <= facts.minimumThrough) {
        if (++count > 24)
          throw new Error("Keep a wage-floor version within 24 months.");
        if (!companyBlockers(facts, m).length) {
          await db.query(
            `INSERT INTO hrms_payroll_policy_versions(name,state_code,wage_category,effective_from,effective_to,rules,source_references,approved_by,setup_facts_id)
            VALUES($1,'TG',$2,$3::date,$4::date,$5::jsonb,$6,$7,$8)`,
            [
              `Managed Telangana rules ${m}`,
              facts.wageCategory,
              m + "-01",
              monthLast(m),
              JSON.stringify(managedPolicy(facts, m)),
              `${SIMPLE_RULE_VERSION}; Company facts confirmed by owner; minimum wage: ${facts.minimumReference}; ${RULE_SOURCES.join(" ")}`,
              actor,
              row.id,
            ],
          );
        }
        const d = new Date(m + "-01T00:00:00Z");
        d.setUTCMonth(d.getUTCMonth() + 1);
        m = d.toISOString().slice(0, 7);
      }
    }
    await db.query(
      "INSERT INTO app_audit_events(actor_user_id,action,metadata)VALUES($1,'hrms.payroll.company_facts',$2::jsonb)",
      [
        actor,
        JSON.stringify({ versionId: row.id, ruleVersion: SIMPLE_RULE_VERSION }),
      ],
    );
    return row;
  });
}
export async function recordEmployeeFacts(
  employeeId: number,
  m: string,
  value: unknown,
  actor: number,
) {
  const e = employeeFactsSchema.parse(value);
  simpleInputSchema.parse({
    employeeId,
    month: m,
    basis: "monthly_gross",
    amount: 1,
  });
  return payrollTransaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(127934525,1)");
    await requireUnlocked(m, db);
    await db.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", [
      employeeId,
    ]);
    const company = (
      await db.query(
        "SELECT * FROM hrms_payroll_company_facts ORDER BY id DESC LIMIT 1",
      )
    ).rows[0];
    if (!company) throw new Error("Save company payroll settings first.");
    const f = companyFactsSchema.parse(company.facts);
    const pending = companyBlockers(f, m);
    if (pending.length) throw new Error(pending.join(" "));
    if (e.pfMember && !f.pfRegistered)
      throw new Error("PF membership requires company PF registration review.");
    const prior = (
      await db.query(
        "SELECT details FROM hrms_employee_tax_versions WHERE employee_id=$1 AND financial_year=$2 ORDER BY id DESC LIMIT 1",
        [employeeId, fiscalYear(m)],
      )
    ).rows[0];
    const defaults = managedProfile(f, m, e);
    const details = taxProfileSchema.parse({
      ...defaults,
      ...prior?.details,
      ...e.declarations,
      regime: e.regime,
      resident: e.resident,
      ageAtYearEnd: defaults.ageAtYearEnd,
      pfCovered: e.pfMember,
      esiCovered: f.esiRegistered,
      gratuityCovered:
        prior?.details?.gratuityCovered || defaults.gratuityCovered,
      minimumWageConfirmed: true,
      priorCompanyPayrollReviewed: true,
    });
    const row = (
      await db.query(
        `INSERT INTO hrms_employee_tax_versions(employee_id,financial_year,details,proof_reference,approved_by,setup_facts_id,simple_employee_facts)VALUES($1,$2,$3::jsonb,$4,$5,$6,$7::jsonb)RETURNING id`,
        [
          employeeId,
          fiscalYear(m),
          JSON.stringify(details),
          "CEO confirmed employee coverage/residency/age and complete earlier company payroll. Unreported external income/deductions are not included; existing reported declarations retained. New regime is the default unless another choice is recorded.",
          actor,
          company.id,
          JSON.stringify(e),
        ],
      )
    ).rows[0];
    return row;
  });
}
export async function previewSimpleSalary(value: unknown) {
  const input = simpleInputSchema.parse(value);
  const employee = (
    await query(
      "SELECT id,full_name,employee_code,is_active,employment_status FROM users WHERE id=$1",
      [input.employeeId],
    )
  ).rows[0];
  if (!employee) throw new Error("Employee not found.");
  if (
    employee.is_active === false ||
    ["inactive", "resigned"].includes(employee.employment_status)
  )
    throw new Error(
      "Reactivate the employee before creating a new salary package.",
    );
  const company = await getCompanyFacts();
  const facts = company ? companyFactsSchema.parse(company.facts) : undefined;
  const pending = companyBlockers(facts, input.month);
  const profile = (
    await query(
      "SELECT * FROM hrms_employee_tax_versions WHERE employee_id=$1 AND financial_year=$2 ORDER BY id DESC LIMIT 1",
      [input.employeeId, fiscalYear(input.month)],
    )
  ).rows[0];
  if (!profile || Number(profile.setup_facts_id) !== Number(company?.id))
    pending.push(
      "Confirm this employee’s short payroll details for the saved company settings.",
    );
  const policy = company
    ? (
        await query(
          "SELECT id FROM hrms_payroll_policy_versions WHERE setup_facts_id=$1 AND effective_from=$2::date",
          [company.id, input.month + "-01"],
        )
      ).rows[0]
    : null;
  // Final approval must use confirmed membership, not a draft override.
  if (
    profile &&
    input.pfEnabled !== undefined &&
    profile.details.pfCovered !== input.pfEnabled
  )
    pending.push(
      "Confirm the changed PF membership in Employee payroll details before approving this salary.",
    );
  if (!pending.length && policy) {
    try {
      const approvalInput = {
        ...input,
        policyId: Number(policy.id),
        companyFactsId: Number(company.id),
      };
      const estimate = await estimateCtc(approvalInput);
      return {
        status: "ready" as const,
        input,
        quote: estimate.quote,
        pending: [] as string[],
        assumptions: estimate.quote.assumptions,
        previewHash: estimate.previewHash,
        approvalInput,
        ruleVersion: SIMPLE_RULE_VERSION,
        employee,
      };
    } catch (e) {
      pending.push(e instanceof Error ? e.message : "Payroll needs review.");
    }
  }
  if (!policy && !pending.length)
    pending.push("Company payroll settings do not cover this salary month.");
  const assumptions = [
    "Indicative only: the proposed split is Basic 50%, HRA 40% of Basic, and remaining allowance. Statutory wages may differ from Basic.",
    "PF uses the proposed statutory wage calculation and dated ceiling. Company registration and employee membership must be confirmed.",
    "ESI, minimum wages and employer provisions remain subject to the outstanding setup checks. An indicative take-home is not approved pay.",
    profile
      ? "Draft tax comparison uses the recorded employee choice and declarations. Earlier issued company payroll is reconciled in the approval calculation, not this indicative projection."
      : "Draft tax comparison assumes resident status, age below 60 and salary-only income. Earlier issued company payroll and reported declarations are reconciled on approval.",
  ];
  let quote: ReturnType<typeof quoteCtc> | null = null;
  if (input.pfEnabled !== undefined)
    assumptions.push(
      input.pfEnabled
        ? "This proposal includes PF contributions. Confirm employee membership before approval."
        : "PF is disabled in this proposal: employee and employer PF are zero. Confirm that PF does not apply in Employee payroll details before approval.",
    );
  try {
    quote = quoteCtc(
      input.basis,
      input.amount,
      managedPolicy(facts, input.month, true),
      {
        ...(profile
          ? taxProfileSchema.parse(profile.details)
          : managedProfile(facts, input.month)),
        ...(input.pfEnabled === undefined
          ? {}
          : { pfCovered: input.pfEnabled }),
      },
      input.month,
    );
  } catch (e) {
    pending.push(
      e instanceof Error
        ? e.message
        : "Unable to calculate an indicative breakup.",
    );
  }
  return {
    status: "indicative" as const,
    input,
    quote,
    pending: [...new Set(pending)],
    assumptions,
    previewHash: null,
    approvalInput: null,
    ruleVersion: SIMPLE_RULE_VERSION,
    employee,
  };
}
export async function saveSalaryDraft(value: unknown, actor: number) {
  const preview = await previewSimpleSalary(value);
  const row = (
    await query(
      "INSERT INTO hrms_salary_drafts(employee_id,effective_month,input,preview,created_by)VALUES($1,$2::date,$3::jsonb,$4::jsonb,$5)RETURNING id",
      [
        preview.input.employeeId,
        preview.input.month + "-01",
        JSON.stringify(preview.input),
        JSON.stringify(preview),
        actor,
      ],
    )
  ).rows[0];
  return { id: Number(row.id), preview };
}
export async function approveSimpleSalary(
  value: unknown,
  hash: string,
  actor: number,
) {
  const preview = await previewSimpleSalary(value);
  if (preview.status !== "ready" || !preview.approvalInput)
    throw new Error(preview.pending.join(" "));
  if (hash !== preview.previewHash)
    throw new Error("Salary or setup changed. Preview again before approval.");
  return saveCtc({ ...preview.approvalInput, previewHash: hash }, actor);
}
