import { test, expect } from "@playwright/test";
import { SignJWT } from "jose";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
test.skip(
  !process.env.HRMS_STAGING_SECRET || !process.env.HRMS_STAGING_USER_ID,
  "Needs an isolated HRMS staging restore.",
);
test.beforeEach(async ({ context, baseURL }) => {
  if (!["localhost", "127.0.0.1"].includes(new URL(baseURL!).hostname))
    throw new Error("These tests only run on isolated localhost staging.");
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
async function employee(page: any) {
  const name = "Simple payroll QA " + crypto.randomUUID().slice(0, 8);
  const r = await page.request.post("/api/hrms/employees", {
    data: {
      fullName: name,
      designation: "Talent Acquisition/IT Recruiter",
      department: "Human Resources",
      workLocation: "Hyderabad",
      email: crypto.randomUUID() + "@example.test",
      joiningDate: "2026-04-01",
      status: "active",
      role: "employee",
    },
  });
  expect(r.ok(), await r.text()).toBe(true);
  return { ...(await r.json()), name };
}
async function choose(page: any, e: any) {
  const form = page.getByRole("region", { name: "CTC setup", exact: true });
  await form.getByRole("combobox", { name: "Employee", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Search employees", exact: true })
    .fill(e.name);
  await page.getByRole("option", { name: e.name, exact: true }).click();
  await expect(
    form.getByRole("combobox", { name: "Employee", exact: true }),
  ).toHaveText(e.name);
  return form;
}
test("salary approval and May generation work without the removed minimum-wage form", async ({
  page,
}, info) => {
  const e = await employee(page);
  const saved = await page.request.post("/api/hrms/payroll/simple", {
    data: {
      action: "company",
      confirmed: true,
      facts: {
        state: "TG",
        city: "Synthetic staging city",
        headcount: 6,
        highestHeadcount: 6,
        pfRegistered: true,
        esiRegistered: false,
        ordinaryOffice: true,
        minimumWage: 15000,
        wageCategory: "10000",
        minimumFrom: "2026-06",
        minimumThrough: "2027-03",
        minimumReference: "",
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.goto("/hrms/ctc");
  const form = await choose(page, e);
  await form.getByLabel("Salary starts from", { exact: true }).fill("2026-05");
  await form.getByLabel("Amount (₹)", { exact: true }).fill("15150");
  await form
    .getByLabel("PF contributions enabled for this salary", { exact: true })
    .uncheck();
  await form
    .getByRole("button", { name: "Preview salary breakup", exact: true })
    .click();
  const checks = page.getByLabel("Remaining payroll checks", { exact: true });
  await expect(checks).not.toContainText("wage category");
  await expect(
    checks.getByRole("button", {
      name: "Company payroll settings",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Minimum-wage check for your staff", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel("Staff wage category", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel("Notification / verification reference", { exact: true }),
  ).toHaveCount(0);
  await checks
    .getByRole("button", { name: "Employee payroll details", exact: true })
    .click();
  const ef = page.getByRole("form", {
    name: "Employee payroll facts",
    exact: true,
  });
  await expect(
    ef.getByRole("button", { name: "Confirm employee details", exact: true }),
  ).toBeEnabled();
  await ef.getByRole("checkbox").last().check();
  await ef
    .getByRole("button", { name: "Confirm employee details", exact: true })
    .click();
  await expect(form.getByRole("status")).toContainText(
    "Employee details saved",
  );
  const preview = page.getByRole("region", {
    name: "Salary preview",
    exact: true,
  });
  await expect(checks).toHaveCount(0);
  await preview.getByText("Calculation details", { exact: true }).click();
  await expect(preview).toContainText(
    "Minimum-wage verification is not performed",
  );
  await page.screenshot({
    path: `test-results/hrms-no-wage-form-${info.project.name}.png`,
    fullPage: true,
  });
  await preview
    .getByRole("button", { name: "Approve and save salary", exact: true })
    .click();
  await page
    .getByRole("region", { name: "Saved salary history", exact: true })
    .getByRole("link", { name: "Generate payslip", exact: true })
    .click();
  await page
    .getByLabel(
      "I confirm these eligible and absent days. Missing attendance has not been treated as absence.",
    )
    .check();
  await page
    .getByRole("button", { name: "Preview payslip", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Payslip preview", exact: true }),
  ).toContainText("15,000");
  await page
    .getByRole("button", { name: "Generate payslip", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Download PDF", exact: true }),
  ).toBeVisible();
});

test("an earlier payslip month reviews the approved package once and carries PAN/bank into later payslips", async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const e = await employee(page);
  const post = async (data: any) => {
    const r = await page.request.post("/api/hrms/payroll/simple", { data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  await post({
    action: "company",
    confirmed: true,
    facts: {
      state: "TG",
      city: "Synthetic staging city",
      headcount: 6,
      highestHeadcount: 6,
      pfRegistered: true,
      esiRegistered: false,
      ordinaryOffice: true,
    },
  });
  await post({
    action: "employee",
    employeeId: Number(e.id),
    month: "2026-12",
    confirmed: true,
    facts: {
      resident: true,
      ageBand: "under60",
      pfMember: false,
      earlierPayrollComplete: true,
    },
  });
  const input = {
    employeeId: Number(e.id),
    month: "2026-12",
    basis: "monthly_gross",
    amount: 15150,
    pfEnabled: false,
    identifiers: { pan: "ABCDE1234F", bankAccountNumber: "001234567890" },
  };
  await post({
    action: "draft",
    input: { ...input, month: "2026-05", amount: 15000 },
  });
  await page.goto(`/hrms/employees/${e.id}?tab=salary&salaryMonth=2026-05`);
  await page
    .getByRole("button", { name: "Generate payslip", exact: true })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Review saved salary", exact: true })
      .getByLabel("Amount (₹)", { exact: true }),
  ).toHaveValue("15000");
  await page
    .getByRole("region", { name: "Review saved salary", exact: true })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  // This mimics approval in another tab: the open page still has the older draft cached.
  const estimate = await post({ action: "preview", input });
  await post({
    action: "approve",
    input,
    previewHash: estimate.previewHash,
    confirmed: true,
  });
  await page
    .getByRole("button", { name: "Generate payslip", exact: true })
    .click();
  await expect(
    page.getByText(/The saved salary starts in December 2026/),
  ).toBeVisible();
  const review = page.getByRole("region", {
    name: "Review saved salary",
    exact: true,
  });
  await expect(review.getByLabel("Amount (₹)", { exact: true })).toHaveValue(
    "15150",
  );
  await expect(
    review.getByLabel("Salary starts from", { exact: true }),
  ).toHaveValue("2026-05");
  await expect(review.getByLabel("PAN", { exact: true })).toHaveValue(
    "ABCDE1234F",
  );
  await expect(
    review.getByLabel("Bank account number", { exact: true }),
  ).toHaveValue("001234567890");
  await expect(
    review.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeEnabled();
  await review.getByLabel("PAN", { exact: true }).fill("BCDEF2345G");
  await review
    .getByLabel("Bank account number", { exact: true })
    .fill("00000111222333");
  await review
    .getByRole("button", { name: "Preview salary breakup", exact: true })
    .click();
  const preview = review.getByRole("region", {
    name: "Salary preview",
    exact: true,
  });
  await expect(
    preview.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeEnabled();
  const download = page.waitForEvent("download");
  await preview
    .getByRole("button", {
      name: "Download draft payslip preview",
      exact: true,
    })
    .click();
  const path = `test-results/hrms-bank-pan-draft-${info.project.name}.pdf`;
  await (await download).saveAs(path);
  const parse = createRequire(process.cwd() + "/package.json")(
    "pdf-parse/lib/pdf-parse.js",
  );
  const draftText = (await parse(await readFile(path))).text;
  expect(draftText).toContain("BCDEF2345G");
  expect(draftText).toContain("00000111222333");
  await preview
    .getByRole("button", { name: "Approve and save salary", exact: true })
    .click();
  await expect(review).toHaveCount(0);
  await page.getByLabel("Salary month", { exact: true }).fill("2026-06");
  await expect(page).toHaveURL(/salaryMonth=2026-06/);
  await expect(
    page.getByRole("region", { name: "Review saved salary", exact: true }),
  ).toHaveCount(0);
  await page
    .getByLabel(
      "I confirm these eligible and absent days. Missing attendance has not been treated as absence.",
    )
    .check();
  await page
    .getByRole("button", { name: "Preview payslip", exact: true })
    .click();
  const slip = page.getByRole("region", {
    name: "Payslip preview",
    exact: true,
  });
  await expect(slip).toContainText("BCDEF2345G");
  await expect(slip).toContainText("00000111222333");
  await page
    .getByRole("button", { name: "Generate payslip", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Download PDF", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `test-results/hrms-one-approval-${info.project.name}.png`,
    fullPage: true,
  });
});

test("custom salary drafts can be previewed, saved and printed without employee approval", async ({
  page,
}, info) => {
  const e = await employee(page);
  await page.goto("/hrms/ctc");
  const form = await choose(page, e);
  await form.getByLabel("Salary starts from", { exact: true }).fill("2026-10");
  await form
    .getByRole("combobox", { name: "Amount means", exact: true })
    .selectOption("monthly_net");
  await form.getByLabel("Amount (₹)", { exact: true }).fill("15000");
  await form
    .getByLabel("PF contributions enabled for this salary", { exact: true })
    .uncheck();
  await form
    .getByRole("button", { name: "Preview salary breakup", exact: true })
    .click();
  const preview = page.getByRole("region", {
    name: "Salary preview",
    exact: true,
  });
  await expect(
    preview.getByText("Indicative salary preview — draft only", {
      exact: true,
    }),
  ).toBeVisible();
  await form.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(form.getByRole("status")).toContainText("Draft saved");
  const download = page.waitForEvent("download");
  await preview
    .getByRole("button", {
      name: "Download draft payslip preview",
      exact: true,
    })
    .click();
  const draftPdf = await download;
  expect(draftPdf.suggestedFilename()).toContain("salary-preview-");
  await draftPdf.saveAs(
    `test-results/hrms-pf-off-draft-${info.project.name}.pdf`,
  );
  await expect(
    preview.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeDisabled();
  await page.screenshot({
    path: `test-results/hrms-simple-draft-${info.project.name}.png`,
    fullPage: true,
  });
  await page.goto(`/hrms/employees/${e.id}?tab=salary&salaryMonth=2026-11`);
  const generate = page.getByRole("button", {
    name: "Generate payslip",
    exact: true,
  });
  await expect(generate).toBeEnabled();
  await generate.click();
  const review = page.getByRole("region", {
    name: "Review saved salary",
    exact: true,
  });
  await expect(review.getByLabel("Amount (₹)", { exact: true })).toHaveValue(
    "15000",
  );
  await expect(
    review.getByRole("combobox", { name: "Amount means", exact: true }),
  ).toHaveValue("monthly_net");
  await expect(
    review.getByLabel("PF contributions enabled for this salary", {
      exact: true,
    }),
  ).not.toBeChecked();
  await expect(
    review.getByLabel("Salary starts from", { exact: true }),
  ).toHaveValue("2026-11");
  await expect(
    review.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    review.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(generate).toBeEnabled();
  await generate.click();
  await review
    .getByRole("button", { name: "Preview salary breakup", exact: true })
    .click();
  await expect(
    review.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    review.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeDisabled();
  const slips = await page.request.get(`/api/payslips/${e.id}`);
  expect((await slips.json()).payslips).toHaveLength(0);
  await page.screenshot({
    path: `test-results/hrms-generate-visible-${info.project.name}.png`,
    fullPage: true,
  });
});
test("CEO confirms short facts, approves custom CTC, and generates individual and queued payslips", async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const e = await employee(page);
  await page.goto("/hrms/ctc");
  const form = await choose(page, e);
  await form.getByLabel("Salary starts from", { exact: true }).fill("2026-10");
  await page.getByText("Company payroll settings", { exact: true }).click();
  const company = page.getByRole("form", {
    name: "Company payroll facts",
    exact: true,
  });
  await company
    .getByLabel("Work city / district", { exact: true })
    .fill("Synthetic staging city");
  await company
    .getByLabel("Highest staff count ever", { exact: true })
    .fill("6");
  await company
    .getByRole("combobox", {
      name: "Ordinary office work, without hazardous operations",
      exact: true,
    })
    .selectOption("true");
  await company.getByRole("checkbox").check();
  await company
    .getByRole("button", { name: "Save company facts", exact: true })
    .click();
  await expect(form.getByRole("status")).toContainText("Company facts saved");
  await page
    .getByText("Employee payroll details — confirm once per tax year", {
      exact: true,
    })
    .click();
  const ef = page.getByRole("form", {
    name: "Employee payroll facts",
    exact: true,
  });
  await ef.getByRole("checkbox").last().check();
  await ef
    .getByRole("button", { name: "Confirm employee details", exact: true })
    .click();
  await expect(form.getByRole("status")).toContainText(
    "Employee details saved",
  );
  const net = info.project.name === "mobile-chrome";
  const amount = net ? 22345.67 : 333333.33;
  await form
    .getByRole("combobox", { name: "Amount means", exact: true })
    .selectOption(net ? "monthly_net" : "annual_ctc");
  await form.getByLabel("Amount (₹)", { exact: true }).fill(String(amount));
  await form
    .getByRole("button", { name: "Preview salary breakup", exact: true })
    .click();
  const preview = page.getByRole("region", {
    name: "Salary preview",
    exact: true,
  });
  await expect(
    preview.getByText("Salary breakup ready for approval", { exact: true }),
  ).toBeVisible();
  await expect(
    preview.getByRole("button", {
      name: "Approve and save salary",
      exact: true,
    }),
  ).toBeEnabled();
  await expect(
    preview.getByRole("checkbox", {
      name: "I approve this salary breakup, company cost and effective month.",
      exact: true,
    }),
  ).toHaveCount(0);
  await preview
    .getByRole("button", { name: "Approve and save salary", exact: true })
    .click();
  const history = page.getByRole("region", {
    name: "Saved salary history",
    exact: true,
  });
  await expect(
    history.getByRole("link", { name: "CTC breakup PDF", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `test-results/hrms-simple-saved-${info.project.name}.png`,
    fullPage: true,
  });
  await history
    .getByRole("link", { name: "Generate payslip", exact: true })
    .click();
  await expect(page.getByLabel("Salary month", { exact: true })).toHaveValue(
    "2026-10",
  );
  await page
    .getByRole("button", { name: "Preview payslip", exact: true })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Confirm the eligible" }),
  ).toContainText("Confirm the eligible");
  await page
    .getByLabel(
      "I confirm these eligible and absent days. Missing attendance has not been treated as absence.",
    )
    .check();
  await page
    .getByRole("button", { name: "Preview payslip", exact: true })
    .click();
  const slipPreview = page.getByRole("region", {
    name: "Payslip preview",
    exact: true,
  });
  await expect(slipPreview).toBeVisible();
  await expect(slipPreview).toContainText(e.name);
  await expect(
    slipPreview.getByText("PF Number / UAN", { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Show PF/UAN details on payslip", { exact: true })
    .uncheck();
  await expect(slipPreview).toHaveCount(0);
  await page
    .getByRole("button", { name: "Preview payslip", exact: true })
    .click();
  await expect(slipPreview).toBeVisible();
  await expect(
    slipPreview.getByText("PF Number / UAN", { exact: true }),
  ).toHaveCount(0);
  await expect(
    slipPreview.getByText("Employee PF", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Generate payslip", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Download PDF", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("PF Number / UAN", { exact: true })).toHaveCount(
    0,
  );
  const hiddenPdf = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download PDF", exact: true }).click();
  await (
    await hiddenPdf
  ).saveAs(`test-results/hrms-pf-hidden-${info.project.name}.pdf`);
  await page.getByRole("button", { name: /Close$/ }).click();
  await page.goto("/hrms/payroll");
  const batch = page.getByRole("region", {
    name: "Review and generate selected payslips",
    exact: true,
  });
  await batch.getByLabel("Salary month", { exact: true }).fill("2026-11");
  await batch.getByLabel(`Select ${e.name}`, { exact: true }).check();
  await batch
    .getByLabel(`Eligible days for ${e.name}`, { exact: true })
    .fill("30");
  await batch.getByLabel(`Absence for ${e.name}`, { exact: true }).fill("0");
  await batch.getByLabel(`Confirm days for ${e.name}`, { exact: true }).check();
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
    batch.getByText(e.name + ": success", { exact: false }),
  ).toBeVisible({ timeout: 45000 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
});

test("an older automatic setup opens a prefilled draft review instead of a failing generate action", async ({
  page,
}) => {
  const e = await employee(page);
  // Simulate the shape of an existing pre-review salary row; no legacy payroll is posted.
  await page.route(
    `**/api/salary-structures/${e.id}?month=*`,
    async (route) => {
      await route.fulfill({
        json: {
          structure: {
            id: 987654,
            employee_id: e.id,
            ctc_annual: "180000",
            effective_from: "2026-10-01",
            tax_regime: "new_regime",
            pf_enabled: true,
            employee_pf_enabled: true,
            employer_pf_included_in_ctc: true,
            agreed_breakup: null,
            package_review: null,
            payroll_package: null,
          },
        },
      });
    },
  );
  await page.goto(`/hrms/employees/${e.id}?tab=salary&salaryMonth=2026-10`);
  await expect(
    page.getByText(
      "This older automatic setup has not been reviewed for payroll.",
      { exact: false },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Preview payslip", exact: true })
    .click();
  const review = page.getByRole("region", {
    name: "Review saved salary",
    exact: true,
  });
  await expect(review.getByLabel("Amount (₹)", { exact: true })).toHaveValue(
    "180000",
  );
  await expect(
    review.getByRole("region", { name: "Salary preview", exact: true }),
  ).toContainText("Indicative salary preview");
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .getByRole("button", { name: "Generate payslip", exact: true })
    .click();
  await expect(review).toBeVisible();
  await expect(review.getByLabel("Amount (₹)", { exact: true })).toHaveValue(
    "180000",
  );
  const salaryMonth = page.getByLabel("Salary month", { exact: true });
  await expect(salaryMonth).toBeEnabled();
  await salaryMonth.fill("2026-11");
  await expect(salaryMonth).toHaveValue("2026-11");
  await expect(review).toHaveCount(0);
  await expect(
    page.getByLabel("Eligible days before absence", { exact: true }),
  ).toHaveValue("30");
  await page
    .getByRole("button", { name: "Preview payslip", exact: true })
    .click();
  await expect(
    review.getByLabel("Salary starts from", { exact: true }),
  ).toHaveValue("2026-11");
});
test("employees cannot read drafts, approve pay or change company facts", async ({
  page,
  context,
  baseURL,
}) => {
  const e = JSON.parse(process.env.HRMS_STAGING_EMPLOYEE!);
  const token = await new SignJWT({
    user_id: Number(e.id),
    email: e.email,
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
    (await page.request.get("/api/hrms/payroll/simple?employeeId=31")).status(),
  ).toBe(403);
  for (const action of ["company", "draft", "approve"])
    expect(
      (
        await page.request.post("/api/hrms/payroll/simple", {
          data: {
            action,
            input: {
              employeeId: 31,
              month: "2026-10",
              basis: "monthly_gross",
              amount: 15000,
            },
          },
        })
      ).status(),
    ).toBe(403);
});
