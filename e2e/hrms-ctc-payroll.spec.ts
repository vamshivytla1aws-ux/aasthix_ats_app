import { test, expect } from "@playwright/test";
import { SignJWT } from "jose";
import { policy, profile } from "../tests/fixtures/ctc";
test.skip(
  !process.env.HRMS_STAGING_SECRET || !process.env.HRMS_STAGING_USER_ID,
  "Requires an isolated HRMS staging restore.",
);

test("missing company rules give an actionable setup flow instead of a disabled preview",async({page})=>{
  const data=await (await page.request.get('/api/hrms/ctc?employeeId=0')).json();
  const first=data.employees[0];
  await page.route('**/api/hrms/ctc?employeeId=*',async route=>{
    const response=await route.fetch();const body=await response.json();
    await route.fulfill({response,json:{...body,policies:[],profiles:[],taxRules:body.taxRules.map((r:any)=>({...r,approved_at:null}))}});
  });
  await page.goto('/hrms/ctc');
  const form=page.getByRole('region',{name:'CTC setup',exact:true});
  await form.getByRole('combobox',{name:'Employee',exact:true}).click();
  await page.getByRole('textbox',{name:'Search employees',exact:true}).fill(first.full_name);
  await page.getByRole('option',{name:first.full_name,exact:true}).click();
  await expect(form.getByRole('combobox',{name:'Employee',exact:true})).toHaveText(first.full_name);
  await form.getByRole('combobox',{name:'Amount represents',exact:true}).selectOption('annual_ctc');
  await form.getByLabel('Amount (₹)',{exact:true}).fill('421234.56');
  const preview=form.getByRole('button',{name:'Preview breakup and both regimes',exact:true});
  await expect(preview).toBeEnabled();await preview.click();
  await expect(form.getByRole('status')).toContainText('No company payroll rules are saved');
  await expect(page.getByRole('region',{name:'Approve company policy version',exact:true})).toBeVisible();
  await expect(form.getByRole('region',{name:'Payroll setup steps',exact:true})).toContainText('Not saved for this month');
});
test.beforeEach(async ({ context, baseURL }) => {
  if (!["127.0.0.1", "localhost"].includes(new URL(baseURL!).hostname))
    throw new Error("These tests only run on an isolated local database.");
  const token = await new SignJWT({
    user_id: Number(process.env.HRMS_STAGING_USER_ID),
    email: "hrms-staging@example.test",
    token_version: 1,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.HRMS_STAGING_SECRET));
  await context.addCookies([
    { name: "ats_token", value: token, url: new URL(baseURL!).origin },
  ]);
});
test("HR saves an exact monthly salary through the screens and generates matching individual and batch PDFs", async ({
  page,
}, testInfo) => {
  test.setTimeout(90000);
  const name = "CTC QA " + crypto.randomUUID().slice(0, 8);
  const employeeResponse = await page.request.post("/api/hrms/employees", {
    data: {
      fullName: name,
      email: crypto.randomUUID() + "@example.test",
      joiningDate: "2026-04-01",
      status: "active",
      role: "employee",
    },
  });
  expect(employeeResponse.ok(), await employeeResponse.text()).toBe(true);
  const employee = await employeeResponse.json();
  let state = await (
    await page.request.get("/api/hrms/ctc?employeeId=" + employee.id)
  ).json();
  for (const rule of state.taxRules.filter((r: any) => !r.approved_at)) {
    const response = await page.request.post("/api/hrms/ctc", {
      data: {
        action: "approveTax",
        id: rule.id,
        confirmed: true,
        note: "Isolated staging official benchmark verification",
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  const policyResponse = await page.request.post("/api/hrms/ctc", {
    data: {
      action: "policy",
      confirmed: true,
      name: "Staging " + name,
      state: "TG",
      category: "Verified staging only",
      from: "2026-10-01",
      to: "2027-03-31",
      rules: policy,
      sources: "Isolated staging policy, official published benchmark fixtures",
    },
  });
  expect(policyResponse.ok(), await policyResponse.text()).toBe(true);
  const policyId = (await policyResponse.json()).id;
  const profileResponse = await page.request.post("/api/hrms/ctc", {
    data: {
      action: "profile",
      employeeId: employee.id,
      financialYear: "FY 2026-27",
      details: profile,
      confirmed: true,
      proofReference:
        "Staging-only employee choice, zero opening payroll and coverage review",
    },
  });
  expect(profileResponse.ok(), await profileResponse.text()).toBe(true);
  await page.goto("/hrms/ctc");
  const form = page.getByRole("region", { name: "CTC setup", exact: true });
  const employeeSelect = form.getByRole("combobox", {
    name: "Employee",
    exact: true,
  });
  let releaseEmployee!: () => void;
  const employeeGate = new Promise<void>((resolve) => {
    releaseEmployee = resolve;
  });
  await page.route(
    `**/api/hrms/ctc?employeeId=${employee.id}`,
    async (route) => {
      await employeeGate;
      await route.continue();
    },
  );
  await employeeSelect.click();
  await page
    .getByRole("textbox", { name: "Search employees", exact: true })
    .fill(name);
  await page.getByRole("option", { name, exact: true }).click();
  try {
    await expect(employeeSelect).toBeVisible();
    await expect(employeeSelect).toHaveText(name);
    await expect(
      form.getByText("Loading selected employee’s salary details…", {
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    releaseEmployee();
  }
  const netSalary = testInfo.project.name === "mobile-chrome";
  const agreedAmount = netSalary ? 22345.67 : 333333.33;
  const templateSelect = form.getByRole("combobox", {
    name: "Reusable template",
    exact: true,
  });
  await templateSelect.selectOption({
    label: netSalary
      ? "Monthly take-home 15000 · version 1"
      : "Monthly gross 15000 · version 1",
  });
  await expect(
    form.getByRole("combobox", { name: "Amount represents", exact: true }),
  ).toHaveValue(netSalary ? "monthly_net" : "monthly_gross");
  await expect(form.getByLabel("Amount (₹)", { exact: true })).toHaveValue(
    /^15000(?:\.00)?$/,
  );
  await form.getByLabel("Effective month", { exact: true }).fill("2026-10");
  await form
    .getByRole("combobox", { name: "Verified company policy", exact: true })
    .selectOption(String(policyId));
  await form
    .getByRole("combobox", { name: "Amount represents", exact: true })
    .selectOption(netSalary ? "monthly_net" : "annual_ctc");
  await form
    .getByLabel("Amount (₹)", { exact: true })
    .fill(String(agreedAmount));
  await expect(templateSelect).toHaveValue("");
  await form
    .getByRole("button", {
      name: "Preview breakup and both regimes",
      exact: true,
    })
    .click();
  const preview = page.getByRole("region", {
    name: "CTC preview",
    exact: true,
  });
  await expect(
    preview.getByText("Monthly cash gross", { exact: true }),
  ).toBeVisible();
  await expect(preview.getByText("New regime", { exact: true })).toBeVisible();
  await preview.getByRole("checkbox").check();
  await preview
    .getByRole("button", { name: "Save employee CTC", exact: true })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Saved salary history", exact: true })
      .getByRole("link", { name: "Download PDF", exact: true }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page
    .getByRole("region", { name: "Saved salary history", exact: true })
    .getByRole("link", { name: "Download PDF", exact: true })
    .click();
  expect((await download).suggestedFilename()).toContain("ctc-");
  await page.screenshot({
    path: `test-results/hrms-ctc-${testInfo.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole("region", { name: "Saved salary history", exact: true })
    .getByRole("link", { name: "Generate payslip", exact: true })
    .click();
  await expect(page.getByLabel("Salary month", { exact: true })).toHaveValue(
    "2026-10",
  );
  await expect(
    page.getByLabel("Eligible days before absence", { exact: true }),
  ).toHaveValue("31");
  const input = {
    employeeId: employee.id,
    month: 10,
    year: 2026,
    paidDays: 31,
    lopDays: 0,
    daysConfirmed: true,
  };
  const salaryPreview = await (
    await page.request.post("/api/payslips/generate", {
      data: { ...input, preview: true },
    })
  ).json();
  if (netSalary)
    expect(salaryPreview.calculation.netMonthlySalary).toBe(agreedAmount);
  else expect(salaryPreview.calculation.summary.ctcAnnual).toBe(agreedAmount);
  const generated = await page.request.post("/api/payslips/generate", {
    data: { ...input, previewHash: salaryPreview.previewHash },
  });
  expect(generated.ok(), await generated.text()).toBe(true);
  const data = await generated.json();
  const pdf = await page.request.get(
    `/api/payslips/${data.payslipId}/download`,
  );
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await page.goto("/hrms/payroll");
  const batch = page.getByRole("region", {
    name: "Review and generate selected payslips",
    exact: true,
  });
  await batch.getByLabel("Salary month", { exact: true }).fill("2026-10");
  await batch.getByLabel(`Select ${name}`, { exact: true }).check();
  await batch
    .getByLabel(`Eligible days for ${name}`, { exact: true })
    .fill("31");
  await batch.getByLabel(`Absence for ${name}`, { exact: true }).fill("0");
  await batch.getByLabel(`Confirm days for ${name}`, { exact: true }).check();
  await batch
    .getByRole("button", { name: "Preview selected employees", exact: true })
    .click();
  await expect(
    batch.getByRole("button", { name: "Generate reviewed PDFs", exact: true }),
  ).toBeEnabled();
  await batch
    .getByRole("button", { name: "Generate reviewed PDFs", exact: true })
    .click();
  await expect(
    batch.getByText(name + ": success", { exact: false }),
  ).toBeVisible({ timeout: 45000 });
  await page.screenshot({
    path: `test-results/hrms-batch-${testInfo.project.name}.png`,
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
});
test("employee login can download only its own CTC and cannot mutate payroll", async ({
  page,
  context,
  baseURL,
}) => {
  const employee = JSON.parse(process.env.HRMS_STAGING_EMPLOYEE!);
  const token = await new SignJWT({
    user_id: Number(employee.id),
    email: employee.email,
    token_version: 1,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.HRMS_STAGING_SECRET));
  await context.clearCookies();
  await context.addCookies([
    { name: "ats_token", value: token, url: new URL(baseURL!).origin },
  ]);
  expect(
    (
      await page.request.post("/api/hrms/ctc", {
        data: { action: "estimate", employeeId: employee.id },
      })
    ).status(),
  ).toBe(403);
  expect((await page.request.get("/api/hrms/ctc/31/breakup")).status()).toBe(
    403,
  );
  expect(
    (
      await page.request.post("/api/hrms/payroll/batches", {
        data: { action: "generate", items: [] },
      })
    ).status(),
  ).toBe(403);
});
