import { beforeAll, beforeEach, afterAll, it, expect, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile, writeFile } from "node:fs/promises";
import { PDFExtract } from "pdf.js-extract";
import { createRequire } from "node:module";
import { policy, profile } from "./fixtures/ctc";
const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    user_id: 1,
    email: "hr@example.test",
    role: "workspace_owner",
    access_scope: "all",
    permissions: {
      "salary.manage": true,
      "salary.view": true,
      "payroll.run": true,
    } as Record<string, boolean>,
  },
  jobs: [] as unknown[],
}));
vi.mock("@/lib/db", () => {
  const query = async (sql: string, values?: unknown[]) => {
    const r = await state.db.query(sql, values);
    return { rows: r.rows, rowCount: r.rows.length || r.affectedRows || 0 };
  };
  return { query, pool: { connect: async () => ({ query, release() {} }) } };
});
vi.mock("@/lib/rbac", () => ({
  requirePermission: async (key: string) =>
    state.access.permissions[key]
      ? { ok: true, access: state.access }
      : { ok: false, status: 403, error: "Forbidden" },
  loadUserAccess: async () => state.access,
}));
vi.mock("@/lib/queue/connection", () => ({ getBullConnection: () => ({}) }));
vi.mock("bullmq", () => ({
  Queue: class {
    async waitUntilReady() {}
    async add(...args: unknown[]) {
      state.jobs.push(args);
    }
  },
  Worker: class {
    on() {
      return this;
    }
  },
}));
import { POST as setup, GET as readSetup } from "@/app/api/hrms/ctc/route";
import { estimateCtc, saveCtc, loadCtcContext } from "@/lib/salary/ctcService";
import { generateCtcPayslip } from "@/lib/salary/ctcPayslip";
import {
  POST as batches,
  GET as readBatch,
} from "@/app/api/hrms/payroll/batches/route";
import { processPayrollItem } from "@/lib/salary/payrollQueue";
import { GET as statement } from "@/app/api/hrms/ctc/[employeeId]/breakup/route";
import { GET as revisions } from "@/app/api/payslips/[id]/revisions/route";
import { unlockPayrollRun } from "@/lib/hrms/payroll";
import { GET as readMonthStructure } from "@/app/api/salary-structures/[employeeId]/route";
import { salarySetupProposal } from "@/lib/salary/setupProposal";
import { managedPolicy } from "@/lib/salary/simpleRules";
import {
  POST as simplePayroll,
  GET as simpleRead,
} from "@/app/api/hrms/payroll/simple/route";
const request = (v: unknown) =>
  new Request("http://localhost/test", {
    method: "POST",
    body: JSON.stringify(v),
  });
const actor = () => state.access as any;
let policyId = 0;
const quoteRequest = () => ({
  employeeId: 2,
  policyId,
  month: "2026-10",
  basis: "annual_ctc" as const,
  amount: 1800000,
});
const days = () => ({
  employeeId: 2,
  month: 10,
  year: 2026,
  paidDays: 31,
  lopDays: 0,
  daysConfirmed: true,
});
async function approveSetup() {
  const response = await setup(
    request({
      action: "policy",
      confirmed: true,
      name: "Verified staging policy",
      state: "TG",
      category: "IT - verified test category",
      from: "2026-10-01",
      to: "2027-03-31",
      rules: policy,
      sources: "Official sources and independent fixture review; staging only",
    }),
  );
  expect(response.status).toBe(200);
  policyId = Number((await response.json()).id);
  for (const row of (
    await state.db.query("SELECT id FROM hrms_payroll_tax_rules")
  ).rows) {
    expect(
      (
        await setup(
          request({
            action: "approveTax",
            id: Number(row.id),
            confirmed: true,
            note: "Official published tax benchmarks reconciled in staging",
          }),
        )
      ).status,
    ).toBe(200);
  }
  expect(
    (
      await setup(
        request({
          action: "profile",
          employeeId: 2,
          financialYear: "FY 2026-27",
          confirmed: true,
          proofReference: "Staging reviewed employee facts and opening payroll",
          details: profile,
        }),
      )
    ).status,
  ).toBe(200);
}
async function save() {
  const estimate = await estimateCtc(quoteRequest());
  return saveCtc({ ...quoteRequest(), previewHash: estimate.previewHash }, 1);
}
beforeAll(async () => {
  state.db = new PGlite();
  await state.db.exec(
    `CREATE TABLE users(id SERIAL PRIMARY KEY,full_name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,role TEXT DEFAULT 'employee',is_active BOOLEAN DEFAULT true,password_hash TEXT,token_version INT DEFAULT 1,created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW());CREATE TABLE app_audit_events(id SERIAL PRIMARY KEY,actor_user_id INT,action TEXT,metadata JSONB);CREATE TABLE user_permissions(user_id INT,permission_key TEXT,allowed BOOLEAN);`,
  );
  for (const name of [
    "0064_employee_attendance.sql",
    "0073_salary_module.sql",
    "0074_hrms_leave_module.sql",
    "0075_hrms_enterprise_modules.sql",
    "0076_payroll_locked_status.sql",
    "0077_hrms_doc_compliance_payroll_controls.sql",
    "0078_payslip_tax_sheet_snapshot.sql",
    "0086_salary_defined_work_days.sql",
    "0104_employee_directory_baseline.sql",
    "0108_agreed_salary_breakup.sql",
    "0109_payslip_employee_snapshot.sql",
    "0110_employee_job_details.sql",
    "0111_hrms_salary_review_and_corrections.sql",
    "0114_hrms_ctc_payroll.sql",
    "0115_hrms_monthly_packages.sql",
    "0116_simple_payroll_setup.sql",
  ])
    await state.db.exec(await readFile("migrations/" + name, "utf8"));
}, 30000);
afterAll(async () => {
  await state.db?.close();
});
beforeEach(async () => {
  await state.db.exec(
    `TRUNCATE users RESTART IDENTITY CASCADE;INSERT INTO users(id,full_name,email,role,employee_code,joining_date,employment_status)VALUES(1,'Sample HR','hr@example.test','workspace_owner','HR-1','2025-04-01','active'),(2,'Sample Employee','employee@example.test','employee','EMP-2','2025-04-01','active'),(3,'Other Employee','other@example.test','employee','EMP-3','2025-04-01','active');`,
  );
  await state.db.exec(
    await readFile("migrations/0114_hrms_ctc_payroll.sql", "utf8"),
  );
  state.access = {
    user_id: 1,
    email: "hr@example.test",
    role: "workspace_owner",
    access_scope: "all",
    permissions: {
      "salary.manage": true,
      "salary.view": true,
      "payroll.run": true,
    },
  };
  state.jobs = [];
  vi.stubEnv("REDIS_URL", "redis://staging.invalid:6379");
  await approveSetup();
});
it("seeds all templates and blocks incomplete / unapproved payroll facts", async () => {
  expect(
    (await state.db.query("SELECT * FROM hrms_salary_templates")).rows,
  ).toHaveLength(10);
  await expect(
    estimateCtc({ ...quoteRequest(), employeeId: 3 }),
  ).rejects.toThrow(/approve/);
  await expect(
    estimateCtc({ ...quoteRequest(), month: "2026-09" }),
  ).rejects.toThrow(/policy/);
});
it("stores immutable employee versions, preserves exact inputs, and prints a separate CTC PDF", async () => {
  const first = await save();
  expect(first.quote.ctcAnnual).toBe(1800000);
  const row = (
    await state.db.query("SELECT * FROM salary_structures WHERE id=$1", [
      first.salaryStructureId,
    ])
  ).rows[0];
  expect(row.payroll_package.basis).toBe("annual_ctc");
  await expect(
    state.db.query("UPDATE salary_structures SET ctc_annual=1 WHERE id=$1", [
      first.salaryStructureId,
    ]),
  ).rejects.toThrow(/immutable/);
  const estimate = await estimateCtc({ ...quoteRequest(), amount: 2000000 });
  await saveCtc(
    { ...quoteRequest(), amount: 2000000, previewHash: estimate.previewHash },
    1,
  );
  expect(
    (await state.db.query("SELECT id FROM salary_structures")).rows,
  ).toHaveLength(2);
  const pdf = await statement(
    new Request("http://localhost/test?structureId=" + first.salaryStructureId),
    { params: { employeeId: "2" } },
  );
  expect(pdf.status).toBe(200);
  expect(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 5)
      .toString(),
  ).toBe("%PDF-");
});
it("rejects stale previews after declarations change and requires confirmed days", async () => {
  const estimate = await estimateCtc(quoteRequest());
  await setup(
    request({
      action: "profile",
      employeeId: 2,
      financialYear: "FY 2026-27",
      confirmed: true,
      proofReference: "Updated employee regime choice",
      details: { ...profile, regime: "old_regime" },
    }),
  );
  await expect(
    saveCtc({ ...quoteRequest(), previewHash: estimate.previewHash }, 1),
  ).rejects.toThrow(/changed/);
  await save();
  expect(
    (
      await generateCtcPayslip(
        { ...days(), daysConfirmed: false, preview: true },
        actor(),
      )
    ).status,
  ).toBe(409);
});
it("hides PF identifiers without changing PF deductions or net, and snapshots the PDF choice", async () => {
  const input = {
    ...quoteRequest(),
    identifiers: { uanNumber: "987654321012", pfNumber: "PF-PRIVATE-987" },
  };
  const estimate = await estimateCtc(input);
  await saveCtc({ ...input, previewHash: estimate.previewHash }, 1);
  const visible = await (
    await generateCtcPayslip({ ...days(), preview: true }, actor())
  ).json();
  const hidden = await (
    await generateCtcPayslip(
      { ...days(), preview: true, showPfDetails: false },
      actor(),
    )
  ).json();
  expect(hidden.calculation).toEqual(visible.calculation);
  expect(hidden.previewHash).not.toBe(visible.previewHash);
  expect(
    (
      await generateCtcPayslip(
        { ...days(), showPfDetails: false, previewHash: visible.previewHash },
        actor(),
      )
    ).status,
  ).toBe(409);
  const generated = await generateCtcPayslip(
    { ...days(), showPfDetails: false, previewHash: hidden.previewHash },
    actor(),
  );
  expect(generated.status, await generated.clone().text()).toBe(200);
  const row = (await state.db.query("SELECT * FROM payslips")).rows[0];
  expect(row.employee_snapshot).toMatchObject({
    showPfDetails: false,
    uanNumber: "987654321012",
    pfNumber: "PF-PRIVATE-987",
  });
  expect(Number(row.net_salary)).toBe(visible.calculation.netMonthlySalary);
  const parse = createRequire(import.meta.url)("pdf-parse/lib/pdf-parse.js");
  const text = (await parse(Buffer.from(row.pdf_blob))).text;
  expect(text).not.toMatch(/987654321012|PF-PRIVATE-987|UAN|PF No\./);
  expect(text).toContain("Employee PF");
  expect(
    hidden.calculation.deductionsAnnual.find(
      (c: any) => c.key === "employee_pf",
    ).amountForMonth,
  ).toBeGreaterThan(0);
});
it("generates matching preview / PDF / stored totals and retains corrected original PDF bytes", async () => {
  await save();
  const response = await generateCtcPayslip(
    { ...days(), preview: true },
    actor(),
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const preview = await response.json();
  const generated = await (
    await generateCtcPayslip(
      { ...days(), previewHash: preview.previewHash },
      actor(),
    )
  ).json();
  expect(generated.payslipId).toBeTruthy();
  const original = (await state.db.query("SELECT * FROM payslips")).rows[0];
  expect(Number(original.net_salary)).toBe(
    preview.calculation.netMonthlySalary,
  );
  const duplicate = await (
    await generateCtcPayslip(
      { ...days(), previewHash: preview.previewHash },
      actor(),
    )
  ).json();
  expect(duplicate.payslipId).toBe(generated.payslipId);
  const changedDays = { ...days(), paidDays: 30 };
  const updated = await (
    await generateCtcPayslip({ ...changedDays, preview: true }, actor())
  ).json();
  expect(
    (
      await generateCtcPayslip(
        { ...changedDays, previewHash: updated.previewHash },
        actor(),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await generateCtcPayslip(
        {
          ...changedDays,
          previewHash: updated.previewHash,
          correctionReason: "One eligible day was entered incorrectly",
        },
        actor(),
      )
    ).status,
  ).toBe(200);
  const originals = (
    await state.db.query("SELECT * FROM hrms_payslip_revisions")
  ).rows;
  expect(originals).toHaveLength(1);
  expect(Buffer.from(originals[0].pdf_blob)).toEqual(
    Buffer.from(original.pdf_blob),
  );
  const list = await revisions(new Request("http://localhost/test"), {
    params: { id: String(original.id) },
  });
  expect((await list.json()).revisions).toHaveLength(1);
});
it("queues reviewed selections once, runs the real processor, and exports complete results", async () => {
  await save();
  const input = { action: "preview", month: 10, year: 2026, items: [days()] };
  const preview = await (await batches(request(input))).json();
  expect(preview.items[0].ready, JSON.stringify(preview)).toBe(true);
  const body = {
    ...input,
    action: "generate",
    retryKey: crypto.randomUUID(),
    items: [{ ...days(), previewHash: preview.items[0].previewHash }],
  };
  const created = await batches(request(body));
  expect(created.status).toBe(200);
  const { batchId } = await created.json();
  expect((await (await batches(request(body))).json()).batchId).toBe(batchId);
  expect(
    (await state.db.query("SELECT * FROM hrms_payroll_batch_items")).rows,
  ).toHaveLength(1);
  const item = (await state.db.query("SELECT id FROM hrms_payroll_batch_items"))
    .rows[0];
  await processPayrollItem(Number(item.id));
  await processPayrollItem(Number(item.id));
  expect((await state.db.query("SELECT * FROM payslips")).rows).toHaveLength(1);
  const zip = await readBatch(
    new Request(`http://localhost/test?id=${batchId}&export=zip`),
  );
  expect(zip.headers.get("Content-Type")).toBe("application/zip");
  expect((await zip.arrayBuffer()).byteLength).toBeGreaterThan(500);
  const csv = await readBatch(
    new Request(`http://localhost/test?id=${batchId}&export=csv`),
  );
  expect(await csv.text()).toContain("Sample Employee");
});
it("honours lock and maker/checker constraints in direct writes and queued work", async () => {
  await save();
  const preview = await (
    await generateCtcPayslip({ ...days(), preview: true }, actor())
  ).json();
  await state.db.exec(
    "INSERT INTO payroll_runs(month,year,status,generated_by_user_id)VALUES(10,2026,'generated',1)",
  );
  await expect(
    state.db.exec(
      "UPDATE payroll_runs SET status='approved',approved_by_user_id=1",
    ),
  ).rejects.toThrow(/cannot approve/);
  await state.db.exec(
    "UPDATE payroll_runs SET status='approved',approved_by_user_id=3;UPDATE payroll_runs SET status='locked'",
  );
  expect(
    (
      await generateCtcPayslip(
        { ...days(), previewHash: preview.previewHash },
        actor(),
      )
    ).status,
  ).toBe(409);
  await expect(save()).rejects.toThrow(/approved or locked/);
  const run = (await state.db.query("SELECT id FROM payroll_runs")).rows[0];
  await unlockPayrollRun(Number(run.id), 1, "Reopen for verified correction");
  expect(
    (
      await state.db.query(
        "SELECT status,approved_by_user_id FROM payroll_runs",
      )
    ).rows[0],
  ).toMatchObject({ status: "generated", approved_by_user_id: null });
});
it("denies employee mutation and another employee’s CTC or historical documents", async () => {
  await save();
  state.access = {
    ...state.access,
    user_id: 3,
    role: "employee",
    permissions: {
      "salary.view": true,
      "salary.manage": true,
      "payroll.run": true,
    },
  };
  expect(
    (await setup(request({ action: "estimate", ...quoteRequest() }))).status,
  ).toBe(403);
  expect(
    (await readSetup(new Request("http://localhost/test?employeeId=2"))).status,
  ).toBe(403);
  expect(
    (
      await statement(new Request("http://localhost/test"), {
        params: { employeeId: "2" },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await batches(
        request({ action: "preview", items: [days()], month: 10, year: 2026 }),
      )
    ).status,
  ).toBe(403);
});
it("rechecks revoked permissions when a reviewed payroll item reaches the worker", async () => {
  await save();
  const selection = {
    action: "preview",
    month: 10,
    year: 2026,
    items: [days()],
  };
  const preview = await (await batches(request(selection))).json();
  expect(
    (
      await batches(
        request({
          ...selection,
          action: "generate",
          retryKey: crypto.randomUUID(),
          items: [{ ...days(), previewHash: preview.items[0].previewHash }],
        }),
      )
    ).status,
  ).toBe(200);
  const item = (await state.db.query("SELECT id FROM hrms_payroll_batch_items"))
    .rows[0];
  state.access.permissions["payroll.run"] = false;
  await expect(processPayrollItem(Number(item.id))).rejects.toThrow(/revoked/);
  expect(
    (await state.db.query("SELECT status FROM hrms_payroll_batch_items"))
      .rows[0].status,
  ).toBe("failed");
  expect((await state.db.query("SELECT * FROM payslips")).rows).toHaveLength(0);
});
it("preserves an agreed 15000 monthly take-home from saved package through issued payslips", async () => {
  const input = {
    ...quoteRequest(),
    basis: "monthly_net" as const,
    amount: 15000,
  };
  const estimate = await estimateCtc(input);
  expect(estimate.quote.selected.net).toBe(15000);
  await saveCtc({ ...input, previewHash: estimate.previewHash }, 1);
  for (const month of [10, 11]) {
    const inputDays = { ...days(), month, paidDays: month === 10 ? 31 : 30 };
    const preview = await (
      await generateCtcPayslip({ ...inputDays, preview: true }, actor())
    ).json();
    expect(preview.calculation.netMonthlySalary).toBe(15000);
    const generated = await generateCtcPayslip(
      { ...inputDays, previewHash: preview.previewHash },
      actor(),
    );
    expect(generated.status).toBe(200);
  }
  expect(
    (
      await state.db.query("SELECT net_salary FROM payslips ORDER BY month")
    ).rows.map((r: any) => Number(r.net_salary)),
  ).toEqual([15000, 15000]);
});
it("saves monthly package templates and uses the annual equivalent for a saved salary", async () => {
  expect(
    (
      await setup(
        request({
          action: "template",
          name: "Monthly package QA",
          basis: "monthly_ctc",
          amount: 25000,
        }),
      )
    ).status,
  ).toBe(200);
  const input = {
    ...quoteRequest(),
    basis: "monthly_ctc" as const,
    amount: 25000,
  };
  const estimate = await estimateCtc(input);
  expect(estimate.quote.ctcAnnual).toBe(300000);
  await saveCtc({ ...input, previewHash: estimate.previewHash }, 1);
  const row = (
    await state.db.query(
      "SELECT ctc_annual,payroll_package FROM salary_structures",
    )
  ).rows[0];
  expect(Number(row.ctc_annual)).toBe(300000);
  expect(row.payroll_package).toMatchObject({
    basis: "monthly_ctc",
    amount: 25000,
  });
});
const simpleCompany = () => ({
  state: "TG",
  city: "Synthetic staging city",
  headcount: 6,
  highestHeadcount: 6,
  pfRegistered: true,
  esiRegistered: false,
  ordinaryOffice: true,
  minimumWage: 1000,
  wageCategory: "Synthetic category only",
  minimumFrom: "2026-10",
  minimumThrough: "2027-03",
  minimumReference: "Synthetic isolated fixture, not a real statutory minimum",
});
const simpleInput = () => ({
  employeeId: 2,
  month: "2026-10",
  basis: "monthly_gross",
  amount: 15000,
});
it("approves and issues May payroll without the retired wage form while recording that the check was not performed", async () => {
  // Existing company facts from before this release: no new policy has been published yet.
  await state.db.query(
    "INSERT INTO hrms_payroll_company_facts(facts,recorded_by) VALUES($1::jsonb,1)",
    [
      JSON.stringify({
        ...simpleCompany(),
        wageCategory: "10000",
        minimumFrom: "2026-06",
        minimumReference: "",
      }),
    ],
  );
  expect(
    (
      await simplePayroll(
        request({
          action: "company",
          confirmed: true,
          facts: {
            ...simpleCompany(),
            wageCategory: "10000",
            minimumFrom: "2026-06",
            minimumReference: "",
          },
        }),
      )
    ).status,
  ).toBe(200);
  const input = {
    ...simpleInput(),
    employeeId: 3,
    month: "2026-05",
    pfEnabled: false,
    amount: 15150,
  };
  const pending = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(pending.pending.join(" ")).toMatch(/employee/);
  expect(pending.pending.join(" ")).not.toMatch(/wage|reference|category/i);
  expect(
    (
      await simplePayroll(
        request({
          action: "approve",
          input,
          confirmed: true,
          previewHash: "fake",
        }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await simplePayroll(
        request({
          action: "employee",
          employeeId: 3,
          month: "2026-05",
          confirmed: true,
          facts: {
            resident: true,
            ageBand: "under60",
            pfMember: false,
            earlierPayrollComplete: true,
          },
        }),
      )
    ).status,
  ).toBe(200);
  const preview = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(preview.status).toBe("ready");
  expect(preview.quote.selected.net).toBe(15000);
  const policy = (
    await state.db.query(
      "SELECT rules FROM hrms_payroll_policy_versions WHERE id=$1",
      [preview.approvalInput.policyId],
    )
  ).rows[0];
  expect(policy.rules).toMatchObject({
    minimumWageCheck: "not_performed",
    minimumMonthlyWage: null,
  });
  const tax = (
    await state.db.query(
      "SELECT details FROM hrms_employee_tax_versions WHERE employee_id=3 ORDER BY id DESC LIMIT 1",
    )
  ).rows[0];
  expect(tax.details.minimumWageConfirmed).toBe(false);
  expect(
    (
      await simplePayroll(
        request({
          action: "approve",
          input,
          confirmed: true,
          previewHash: preview.previewHash,
        }),
      )
    ).status,
  ).toBe(200);
  const dayInput = { ...days(), employeeId: 3, month: 5, paidDays: 31 };
  const slip = await (
    await generateCtcPayslip({ ...dayInput, preview: true }, actor())
  ).json();
  expect(slip.calculation.netMonthlySalary).toBe(15000);
  expect(
    (
      await generateCtcPayslip(
        { ...dayInput, previewHash: slip.previewHash },
        actor(),
      )
    ).status,
  ).toBe(200);
  // A later company-facts save must preserve the already-issued PDF bytes.
  const original = (
    await state.db.query("SELECT pdf_blob FROM payslips WHERE employee_id=3")
  ).rows[0].pdf_blob;
  await simplePayroll(
    request({ action: "company", confirmed: true, facts: simpleCompany() }),
  );
  expect(
    (await generateCtcPayslip({ ...dayInput, preview: true }, actor())).status,
  ).toBe(409);
  expect(
    (await state.db.query("SELECT pdf_blob FROM payslips WHERE employee_id=3"))
      .rows[0].pdf_blob,
  ).toEqual(original);
});
it("keeps legacy and simplified policy modes separate when resolving a later salary month", async () => {
  const company = (
    await state.db.query(
      "INSERT INTO hrms_payroll_company_facts(facts,recorded_by)VALUES($1::jsonb,1)RETURNING id",
      [JSON.stringify(simpleCompany())],
    )
  ).rows[0];
  const legacy: Record<string, any> = { ...policy };
  delete legacy.minimumWageCheck;
  const ids: number[] = [];
  for (const m of ["2026-10", "2026-11"]) {
    ids.push(
      Number(
        (
          await state.db.query(
            "INSERT INTO hrms_payroll_policy_versions(name,state_code,wage_category,effective_from,effective_to,rules,source_references,approved_by,setup_facts_id) VALUES('Legacy monthly test','TG','Synthetic category',$1::date,$2::date,$3::jsonb,'Synthetic preserved policy',1,$4) RETURNING id",
            [
              m + "-01",
              m + (m.endsWith("10") ? "-31" : "-30"),
              JSON.stringify(legacy),
              company.id,
            ],
          )
        ).rows[0].id,
      ),
    );
  }
  const response = await simplePayroll(
    request({ action: "company", facts: simpleCompany(), confirmed: true }),
  );
  const currentCompany = await response.json();
  expect(currentCompany.id).not.toBe(company.id);
  const oldContext = await loadCtcContext(2, ids[0], "2026-11");
  expect(Number(oldContext.policyRow.id)).toBe(ids[1]);
  expect(oldContext.policy.minimumWageCheck).toBe("configured");
  const currentOctober = (
    await state.db.query(
      "SELECT id FROM hrms_payroll_policy_versions WHERE setup_facts_id=$1 AND effective_from='2026-10-01' AND rules->>'minimumWageCheck'='not_performed'",
      [currentCompany.id],
    )
  ).rows[0];
  const currentContext = await loadCtcContext(
    2,
    Number(currentOctober.id),
    "2026-11",
  );
  expect(currentContext.policy.minimumWageCheck).toBe("not_performed");
  expect(currentContext.policy.minimumMonthlyWage).toBeNull();
});
it("reviews an earlier month from the approved package and prints PAN/bank in draft and issued PDFs without changing history", async () => {
  await simplePayroll(
    request({ action: "company", facts: simpleCompany(), confirmed: true }),
  );
  await simplePayroll(
    request({
      action: "employee",
      employeeId: 3,
      month: "2026-12",
      confirmed: true,
      facts: {
        resident: true,
        ageBand: "under60",
        pfMember: false,
        earlierPayrollComplete: true,
      },
    }),
  );
  const december = {
    employeeId: 3,
    month: "2026-12",
    basis: "monthly_gross",
    amount: 15150,
    pfEnabled: false,
    identifiers: { pan: "ABCDE1234F", bankAccountNumber: "001234567890" },
  };
  const d = await (
    await simplePayroll(request({ action: "preview", input: december }))
  ).json();
  expect(
    (
      await simplePayroll(
        request({
          action: "approve",
          input: december,
          previewHash: d.previewHash,
          confirmed: true,
        }),
      )
    ).status,
  ).toBe(200);
  const decemberDays = { ...days(), employeeId: 3, month: 12, paidDays: 31 };
  await simplePayroll(
    request({
      action: "draft",
      input: { ...december, month: "2026-05", amount: 15000 },
    }),
  );
  const missing = await readMonthStructure(
    new Request("http://localhost/api/salary-structures/3?month=2026-05"),
    { params: { employeeId: "3" } },
  );
  expect(missing.status).toBe(404);
  expect((await missing.json()).nextEffectiveMonth).toBe("2026-12");
  const saved = await (
    await simpleRead(
      new Request("http://localhost/api/hrms/payroll/simple?employeeId=3"),
    )
  ).json();
  const proposal = salarySetupProposal(
    saved.history,
    saved.drafts,
    "2026-05",
    false,
  )!;
  expect(proposal.source).toBe("approved");
  expect(proposal.input.amount).toBe(15150);
  const input = {
    ...proposal.input,
    employeeId: 3,
    month: "2026-05",
    identifiers: { pan: " BCDEF2345G ", bankAccountNumber: " 00000111222333 " },
  };
  const parse = createRequire(import.meta.url)("pdf-parse/lib/pdf-parse.js");
  const draft = await simplePayroll(request({ action: "pdf", input }));
  expect(draft.status).toBe(200);
  const text = (await parse(Buffer.from(await draft.arrayBuffer()))).text;
  expect(text).toContain("BCDEF2345G");
  expect(text).toContain("00000111222333");
  const p = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(p.status).toBe("ready");
  expect(p.quote.selected.net).toBe(15000);
  expect(
    (
      await simplePayroll(
        request({
          action: "approve",
          input,
          previewHash: p.previewHash,
          confirmed: true,
        }),
      )
    ).status,
  ).toBe(200);
  const mayDays = { ...days(), employeeId: 3, month: 5, paidDays: 31 };
  const mayPreview = await generateCtcPayslip(
    { ...mayDays, preview: true },
    actor(),
  );
  expect(mayPreview.status, await mayPreview.clone().text()).toBe(200);
  const mp = await mayPreview.json();
  const mayIssued = await generateCtcPayslip(
    { ...mayDays, previewHash: mp.previewHash },
    actor(),
  );
  expect(mayIssued.status, await mayIssued.clone().text()).toBe(200);
  const issued = (
    await state.db.query(
      "SELECT employee_snapshot,pdf_blob FROM payslips WHERE employee_id=3 AND month=5",
    )
  ).rows[0];
  expect(issued.employee_snapshot).toMatchObject({
    pan: "BCDEF2345G",
    bankAccountNumber: "00000111222333",
  });
  const issuedText = (await parse(Buffer.from(issued.pdf_blob))).text;
  expect(issuedText).toContain("BCDEF2345G");
  expect(issuedText).toContain("00000111222333");
  if (process.env.HRMS_IDENTITY_QA_PATH)
    await writeFile(
      process.env.HRMS_IDENTITY_QA_PATH,
      Buffer.from(issued.pdf_blob),
    );
  const june = await generateCtcPayslip(
    { ...mayDays, month: 6, paidDays: 30, preview: true },
    actor(),
  );
  expect(june.status).toBe(200);
  expect((await june.json()).calculation.netMonthlySalary).toBe(15000);
  expect(
    (
      await state.db.query(
        "SELECT id FROM salary_structures WHERE employee_id=3",
      )
    ).rows,
  ).toHaveLength(2);
  expect(
    (
      await state.db.query(
        "SELECT id FROM hrms_employee_tax_versions WHERE employee_id=3",
      )
    ).rows,
  ).toHaveLength(1);
  const dp = await (
    await generateCtcPayslip({ ...decemberDays, preview: true }, actor())
  ).json();
  expect(
    (
      await generateCtcPayslip(
        { ...decemberDays, previewHash: dp.previewHash },
        actor(),
      )
    ).status,
  ).toBe(200);
  const original = (
    await state.db.query(
      "SELECT pdf_blob FROM payslips WHERE employee_id=3 AND month=12",
    )
  ).rows[0].pdf_blob;
  await simplePayroll(
    request({ action: "draft", input: { ...input, amount: 18000 } }),
  );
  expect(
    (
      await state.db.query(
        "SELECT pdf_blob FROM payslips WHERE employee_id=3 AND month=12",
      )
    ).rows[0].pdf_blob,
  ).toEqual(original);
});
it("previews and prints a PF-disabled 15000 take-home with full designation and requested left-hand fields", async () => {
  await state.db.query(
    "UPDATE users SET designation='Talent Acquisition/IT Recruiter',department='Human Resources',work_location='Hyderabad' WHERE id=3",
  );
  const input = {
    ...simpleInput(),
    employeeId: 3,
    month: "2026-04",
    basis: "monthly_net",
    pfEnabled: false,
  };
  const preview = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(preview.quote.selected.net).toBe(15000);
  expect(preview.quote.cost).toMatchObject({
    employeePf: 0,
    benefits: { employerPf: 0 },
    gross: 15000,
    professionalTax: 0,
  });
  expect(preview.status).toBe("indicative");
  const pdf = await simplePayroll(request({ action: "pdf", input }));
  expect(pdf.status, await pdf.clone().text()).toBe(200);
  const bytes = Buffer.from(await pdf.arrayBuffer());
  if (process.env.HRMS_PDF_QA_PATH)
    await writeFile(process.env.HRMS_PDF_QA_PATH, bytes);
  const parsed = await new PDFExtract().extractBuffer(bytes, {});
  expect(parsed.pages).toHaveLength(1);
  const content = parsed.pages[0].content;
  const text = content
    .map((c) => c.str)
    .join(" ")
    .replace(/\s+/g, " ");
  expect(text).toContain("Talent Acquisition/IT Recruiter");
  expect(text).not.toMatch(/Employee PF|PF No\.|UAN/);
  const net = content.find((c) => c.str.trim() === "Net Pay")!,
    month = content.find((c) => c.str.trim() === "Salary Month")!,
    gross = content.find((c) => c.str.trim() === "Gross Earnings")!;
  expect(month.x).toBeLessThan(110);
  expect(net.x).toBeLessThan(110);
  expect(gross.x).toBeLessThan(150);
  expect(month.y).toBeGreaterThan(net.y);
  expect(gross.y).toBeGreaterThan(month.y);
  expect(text).toContain("April 2026");
  const saved = await (
    await simplePayroll(request({ action: "draft", input }))
  ).json();
  expect(saved.preview.input.pfEnabled).toBe(false);
});
it("requires the PF proposal to match confirmed employee membership, then issues without PF at the same take-home", async () => {
  await simplePayroll(
    request({ action: "company", facts: simpleCompany(), confirmed: true }),
  );
  const input = { ...simpleInput(), basis: "monthly_net", pfEnabled: false };
  const mismatch = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(mismatch.status).toBe("indicative");
  expect(mismatch.pending.join(" ")).toMatch(/PF membership/);
  await simplePayroll(
    request({
      action: "employee",
      employeeId: 2,
      month: "2026-10",
      confirmed: true,
      facts: {
        resident: true,
        ageBand: "under60",
        pfMember: false,
        earlierPayrollComplete: true,
      },
    }),
  );
  const ready = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(ready.status).toBe("ready");
  expect(ready.quote.selected.net).toBe(15000);
  const approved = await simplePayroll(
    request({
      action: "approve",
      input,
      confirmed: true,
      previewHash: ready.previewHash,
    }),
  );
  expect(approved.status, await approved.clone().text()).toBe(200);
  const preview = await (
    await generateCtcPayslip({ ...days(), preview: true }, actor())
  ).json();
  expect(preview.calculation.netMonthlySalary).toBe(15000);
  expect(
    preview.calculation.deductionsAnnual.some(
      (c: any) => c.key === "employee_pf",
    ),
  ).toBe(false);
  const generated = await generateCtcPayslip(
    { ...days(), previewHash: preview.previewHash },
    actor(),
  );
  expect(generated.status, await generated.clone().text()).toBe(200);
  const row = (await state.db.query("SELECT * FROM payslips")).rows[0];
  expect(row.employee_snapshot.showPfDetails).toBe(false);
  expect(Number(row.net_salary)).toBe(15000);
});
it("publishes only maintained tax versions without applying retired wage fields to the salary", async () => {
  await state.db.exec("TRUNCATE hrms_payroll_tax_rules RESTART IDENTITY");
  await state.db.exec(
    await readFile("migrations/0114_hrms_ctc_payroll.sql", "utf8"),
  );
  await state.db.exec(
    "INSERT INTO hrms_payroll_tax_rules(financial_year,regime,version,act_reference,source_reference)VALUES('FY 2026-27','new_regime',2,'Custom','Unpublished custom source')",
  );
  const r = await simplePayroll(
    request({
      action: "company",
      facts: { ...simpleCompany(), minimumWage: 20000 },
      confirmed: true,
    }),
  );
  expect(r.status).toBe(200);
  const rules = (
    await state.db.query(
      "SELECT version,approved_at FROM hrms_payroll_tax_rules ORDER BY version",
    )
  ).rows;
  expect(
    rules.filter((v: any) => v.version === 1).every((v: any) => v.approved_at),
  ).toBe(true);
  expect(rules.find((v: any) => v.version === 2).approved_at).toBeNull();
  expect(
    (
      await simplePayroll(
        request({
          action: "employee",
          employeeId: 2,
          month: "2026-10",
          facts: {
            resident: true,
            ageBand: "under60",
            pfMember: true,
            earlierPayrollComplete: true,
          },
          confirmed: true,
        }),
      )
    ).status,
  ).toBe(200);
  const p = await (
    await simplePayroll(request({ action: "preview", input: simpleInput() }))
  ).json();
  expect(p.status).toBe("ready");
  expect(p.pending).toEqual([]);
  expect(
    (
      await simplePayroll(
        request({
          action: "approve",
          input: simpleInput(),
          previewHash: p.previewHash,
          confirmed: true,
        }),
      )
    ).status,
  ).toBe(200);
});
it("previews and saves a draft without company setup, while preventing it from becoming approved payroll", async () => {
  const preview = await (
    await simplePayroll(request({ action: "preview", input: simpleInput() }))
  ).json();
  expect(preview.status).toBe("indicative");
  expect(preview.quote.grossMonthly).toBe(15000);
  expect(preview.pending.join(" ")).toMatch(/company/);
  const saved = await simplePayroll(
    request({ action: "draft", input: simpleInput() }),
  );
  expect(saved.status).toBe(200);
  expect(
    (await state.db.query("SELECT * FROM hrms_salary_drafts")).rows,
  ).toHaveLength(1);
  expect(
    (await state.db.query("SELECT * FROM salary_structures")).rows,
  ).toHaveLength(0);
  expect(
    (
      await simplePayroll(
        request({
          action: "approve",
          input: simpleInput(),
          confirmed: true,
          previewHash: "fake",
        }),
      )
    ).status,
  ).toBe(400);
  const pdf = await simplePayroll(
    request({ action: "pdf", input: simpleInput() }),
  );
  expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
  const parse = createRequire(import.meta.url)("pdf-parse/lib/pdf-parse.js");
  const parsed = await parse(Buffer.from(await pdf.arrayBuffer()));
  expect(parsed.text).toMatch(/DRAFT - NOT ISSUED/);
  const read = await (
    await simpleRead(new Request("http://localhost/test?employeeId=2"))
  ).json();
  expect(read.drafts).toHaveLength(1);
});
it("retains a recorded old-regime choice and declarations in an indicative preview", async () => {
  await setup(
    request({
      action: "profile",
      employeeId: 2,
      financialYear: "FY 2026-27",
      details: {
        ...profile,
        regime: "old_regime",
        previousSalary: 200000,
        old80C: 10000,
      },
      confirmed: true,
      proofReference: "Synthetic recorded employee declarations",
    }),
  );
  const p = await (
    await simplePayroll(request({ action: "preview", input: simpleInput() }))
  ).json();
  expect(p.status).toBe("indicative");
  expect(p.quote.selected).toEqual(p.quote.comparison.old_regime);
  expect(p.quote.selected.annualGross).toBe(290000);
  expect(p.assumptions.join(" ")).toMatch(/recorded employee/);
});
it("reuses an August package in September for confirmed PF-excluded staff without changing August PDFs", async () => {
  await simplePayroll(
    request({ action: "company", facts: simpleCompany(), confirmed: true }),
  );
  await simplePayroll(
    request({
      action: "employee",
      employeeId: 2,
      month: "2026-08",
      confirmed: true,
      facts: {
        resident: true,
        ageBand: "under60",
        pfMember: false,
        earlierPayrollComplete: true,
      },
    }),
  );
  const input = {
    employeeId: 2,
    month: "2026-08",
    basis: "monthly_gross",
    amount: 15150,
    pfEnabled: false,
  };
  const p = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(p.status).toBe("ready");
  const saved = await simplePayroll(
    request({
      action: "approve",
      input,
      previewHash: p.previewHash,
      confirmed: true,
    }),
  );
  expect(saved.status, await saved.clone().text()).toBe(200);
  for (const month of [8, 9]) {
    const d = { ...days(), month, paidDays: month === 8 ? 31 : 30 };
    const preview = await generateCtcPayslip({ ...d, preview: true }, actor());
    expect(preview.status, await preview.clone().text()).toBe(200);
    const quote = await preview.json();
    expect(quote.calculation.netMonthlySalary).toBe(15000);
    const issued = await generateCtcPayslip(
      { ...d, previewHash: quote.previewHash },
      actor(),
    );
    expect(issued.status, await issued.clone().text()).toBe(200);
  }
  const original = (
    await state.db.query("SELECT pdf_blob FROM payslips WHERE month=8")
  ).rows[0].pdf_blob;
  const again = await generateCtcPayslip(
    { ...days(), month: 9, paidDays: 30, preview: true },
    actor(),
  );
  expect(again.status).toBe(200);
  expect(
    (await state.db.query("SELECT pdf_blob FROM payslips WHERE month=8"))
      .rows[0].pdf_blob,
  ).toEqual(original);
  await simplePayroll(
    request({
      action: "employee",
      employeeId: 2,
      month: "2026-09",
      confirmed: true,
      facts: {
        resident: true,
        ageBand: "under60",
        pfMember: true,
        earlierPayrollComplete: true,
      },
    }),
  );
  const policy = (
    await state.db.query(
      "SELECT id FROM hrms_payroll_policy_versions WHERE effective_from='2026-09-01'",
    )
  ).rows[0];
  await expect(loadCtcContext(2, Number(policy.id), "2026-09")).rejects.toThrow(
    /PF transition/,
  );
});
it("restores missing September managed policies idempotently without changing existing versions", async () => {
  const facts = { ...simpleCompany(), salaryWorkflowVersion: 2 };
  const company = (
    await state.db.query(
      "INSERT INTO hrms_payroll_company_facts(facts,recorded_by) VALUES($1::jsonb,1) RETURNING id",
      [JSON.stringify(facts)],
    )
  ).rows[0];
  const rules = managedPolicy(facts as any, "2026-10");
  await state.db.query(
    "INSERT INTO hrms_payroll_policy_versions(name,state_code,wage_category,effective_from,effective_to,rules,source_references,approved_by,setup_facts_id) VALUES('Existing October','TG','Company salary setup','2026-10-01','2026-10-31',$1::jsonb,'Existing reviewed facts',1,$2)",
    [JSON.stringify(rules), company.id],
  );
  const before = (
    await state.db.query(
      "SELECT * FROM hrms_payroll_policy_versions ORDER BY id",
    )
  ).rows;
  const migration = await readFile(
    "migrations/0117_september_managed_payroll_policy.sql",
    "utf8",
  );
  await state.db.exec(migration);
  await state.db.exec(migration);
  const september = (
    await state.db.query(
      "SELECT * FROM hrms_payroll_policy_versions WHERE setup_facts_id=$1 AND effective_from='2026-09-01'",
      [company.id],
    )
  ).rows;
  expect(september).toHaveLength(1);
  expect(september[0].rules).toEqual({ ...rules, transitionApproved: false });
  expect(
    (
      await state.db.query(
        "SELECT * FROM hrms_payroll_policy_versions WHERE effective_from<>'2026-09-01' ORDER BY id",
      )
    ).rows,
  ).toEqual(before);
  expect(
    (
      await state.db.query(
        "SELECT * FROM app_audit_events WHERE action='hrms.payroll.september_policy_restored'",
      )
    ).rows,
  ).toHaveLength(1);
});
it("uses short company/employee facts to approve a package and generates consistent later-month payslips", async () => {
  const company = await simplePayroll(
    request({ action: "company", facts: simpleCompany(), confirmed: true }),
  );
  expect(company.status, await company.clone().text()).toBe(200);
  const duplicate = await simplePayroll(
    request({ action: "company", facts: simpleCompany(), confirmed: true }),
  );
  expect((await duplicate.json()).id).toBe((await company.clone().json()).id);
  const facts = {
    resident: true,
    ageBand: "under60",
    pfMember: true,
    earlierPayrollComplete: true,
  };
  const employee = await simplePayroll(
    request({
      action: "employee",
      employeeId: 2,
      month: "2026-10",
      facts,
      confirmed: true,
    }),
  );
  expect(employee.status, await employee.clone().text()).toBe(200);
  const input = { ...simpleInput(), basis: "monthly_net", amount: 20000 };
  const preview = await (
    await simplePayroll(request({ action: "preview", input }))
  ).json();
  expect(preview.status, JSON.stringify(preview)).toBe("ready");
  expect(preview.quote.selected.net).toBe(20000);
  const saved = await simplePayroll(
    request({
      action: "approve",
      input,
      previewHash: preview.previewHash,
      confirmed: true,
    }),
  );
  expect(saved.status, await saved.clone().text()).toBe(200);
  for (const month of [10, 11]) {
    const inputDays = { ...days(), month, paidDays: month === 10 ? 31 : 30 };
    const p = await (
      await generateCtcPayslip({ ...inputDays, preview: true }, actor())
    ).json();
    expect(p.calculation.netMonthlySalary).toBe(20000);
    expect(
      (
        await generateCtcPayslip(
          { ...inputDays, previewHash: p.previewHash },
          actor(),
        )
      ).status,
    ).toBe(200);
  }
  const original = (
    await state.db.query("SELECT pdf_blob FROM payslips WHERE month=10")
  ).rows[0].pdf_blob;
  await simplePayroll(
    request({ action: "draft", input: { ...input, amount: 22000 } }),
  );
  expect(
    (await state.db.query("SELECT pdf_blob FROM payslips WHERE month=10"))
      .rows[0].pdf_blob,
  ).toEqual(original);
  await simplePayroll(
    request({
      action: "company",
      facts: { ...simpleCompany(), highestHeadcount: 10 },
      confirmed: true,
    }),
  );
  const blocked = await generateCtcPayslip(
    { ...days(), month: 12, paidDays: 31, preview: true },
    actor(),
  );
  expect(blocked.status).toBe(409);
  expect((await blocked.json()).error).toMatch(/facts changed/);
  expect(
    (
      await simplePayroll(
        request({
          action: "approve",
          input,
          previewHash: preview.previewHash,
          confirmed: true,
        }),
      )
    ).status,
  ).toBe(400);
});
it("enforces permissions on simplified salary drafts, settings and previews", async () => {
  state.access = { ...state.access, user_id: 3, role: "employee" };
  expect(
    (await simplePayroll(request({ action: "draft", input: simpleInput() })))
      .status,
  ).toBe(403);
  expect(
    (await simpleRead(new Request("http://localhost/test?employeeId=2")))
      .status,
  ).toBe(403);
  state.access = { ...state.access, role: "manager" };
  expect(
    (
      await simplePayroll(
        request({ action: "company", facts: simpleCompany(), confirmed: true }),
      )
    ).status,
  ).toBe(403);
  expect(
    (await simplePayroll(request({ action: "preview", input: simpleInput() })))
      .status,
  ).toBe(403);
});
it("saves and explicitly clears optional payroll identifiers in a new immutable salary revision", async () => {
  const firstRequest = {
    ...quoteRequest(),
    identifiers: {
      pan: "ABCDE1234F",
      uanNumber: "123456789012",
      bankAccountNumber: "1234567890",
    },
  };
  const first = await estimateCtc(firstRequest);
  await saveCtc({ ...firstRequest, previewHash: first.previewHash }, 1);
  const nextRequest = {
    ...quoteRequest(),
    identifiers: { pan: "", uanNumber: "", bankAccountNumber: "" },
  };
  const next = await estimateCtc(nextRequest);
  await saveCtc({ ...nextRequest, previewHash: next.previewHash }, 1);
  const rows = (
    await state.db.query(
      "SELECT pan,uan_number,bank_account_number FROM salary_structures ORDER BY id",
    )
  ).rows;
  expect(rows).toHaveLength(2);
  expect(rows[0].pan).toBe("ABCDE1234F");
  expect(rows[1]).toMatchObject({
    pan: null,
    uan_number: null,
    bank_account_number: null,
  });
});
