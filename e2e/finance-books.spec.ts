import { test, expect } from "@playwright/test";
import { SignJWT } from "jose";

const enabled = Boolean(
  process.env.FINANCE_STAGING_SECRET && process.env.FINANCE_STAGING_USER_ID,
);
test.skip(
  !enabled,
  "Requires an isolated Finance staging database and local test account.",
);
test.beforeEach(async ({ context, baseURL }) => {
  const url = new URL(baseURL!);
  if (!["127.0.0.1", "localhost"].includes(url.hostname))
    throw new Error(
      "Finance staging tests only run against a local restored database.",
    );
  const token = await new SignJWT({
    user_id: Number(process.env.FINANCE_STAGING_USER_ID),
    email: "finance-staging@example.test",
    token_version: 1,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.FINANCE_STAGING_SECRET));
  await context.addCookies([
    { name: "ats_token", value: token, url: url.origin },
  ]);
});
test("Finance tabs, source history and yearly partner view work on a restored database", async ({
  page,
}) => {
  await page.goto("/finance");
  await expect(
    page.getByRole("heading", { name: "Finance", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Reports are provisional.", { exact: false }),
  ).toBeVisible();
  const navigation = page.getByRole("navigation", {
    name: "Finance sections",
    exact: true,
  });
  for (const tab of [
    "Partners",
    "Partner Accounts",
    "Partner Investments",
    "Company Account",
    "Partner-paid Expenses & Advances",
    "Ledger",
    "Import & Audit",
    "Income & Bills",
    "Reports",
    "Accounts & Settings",
    "Dashboard",
  ]) {
    await navigation.getByRole("button", { name: tab, exact: true }).click();
    await expect(
      navigation.getByRole("button", { name: tab, exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.locator("main")).not.toContainText("Application error");
  }
  await navigation
    .getByRole("button", { name: "Import & Audit", exact: true })
    .click();
  await expect(
    page.getByRole("region", {
      name: "Archived legacy contribution totals",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", {
      name: "Historical classification review",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Export complete Finance archive",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
});
test("a partner can be added and a contribution posted through the actual screens", async ({
  page,
}) => {
  const name = "Finance QA " + crypto.randomUUID().slice(0, 8);
  await page.goto("/finance?tab=partners");
  const form = page.getByRole("region", { name: "Add partner", exact: true });
  await form.getByLabel("Partner name", { exact: true }).fill(name);
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("cell", { name, exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", {
    name: "Finance sections",
    exact: true,
  });
  await nav
    .getByRole("button", { name: "Partner Investments", exact: true })
    .click();
  const entry = page.getByRole("region", {
    name: "Record an entry",
    exact: true,
  });
  await entry
    .getByRole("combobox", { name: "Partner", exact: true })
    .selectOption({ label: name });
  await entry
    .getByRole("combobox", { name: "Bank or cash account", exact: true })
    .selectOption({ label: "Company bank" });
  await entry.getByLabel("Amount (₹)", { exact: true }).fill("1000");
  await entry
    .getByLabel("Description", { exact: true })
    .fill("Staging verification contribution");
  const posted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/finance/books") &&
      response.request().method() === "POST",
  );
  await entry
    .getByRole("button", { name: "Post balanced voucher", exact: true })
    .click();
  expect((await posted).status()).toBe(200);
  await nav
    .getByRole("button", { name: "Partner Accounts", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Partner", exact: true })
    .selectOption({ label: name });
  await expect(page.getByRole("region", { name, exact: true })).toContainText(
    "₹1,000.00",
  );
  await expect(
    page.getByRole("region", { name: "Yearly contributions", exact: true }),
  ).toContainText("₹1,000.00");
  const download = page.waitForEvent("download");
  await page
    .getByRole("region", { name, exact: true })
    .getByRole("link", { name: "Export PDF", exact: true })
    .click();
  expect((await download).suggestedFilename()).toContain("finance-partner");
});
test("concurrent retries use one voucher and mismatched retries are rejected", async ({
  page,
}) => {
  const request = page.request;
  const partner = await (
    await request.post("/api/finance/books", {
      data: {
        action: "partner",
        name: "Retry QA " + crypto.randomUUID(),
        idempotencyKey: crypto.randomUUID(),
      },
    })
  ).json();
  const state = await (
    await request.get("/api/finance/books?preset=full")
  ).json();
  const input = {
    action: "entry",
    template: "capital",
    amountMinor: 12300,
    partnerId: partner.partnerId,
    bankAccountId: state.accounts.find(
      (a: { code: string }) => a.code === "BANK",
    ).id,
    date: new Date().toISOString().slice(0, 10),
    narration: "Staging concurrent retry",
    idempotencyKey: crypto.randomUUID(),
  };
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      request.post("/api/finance/books", { data: input }),
    ),
  );
  for (const response of results) expect(response.status()).toBe(200);
  const ids = await Promise.all(
    results.map(async (response) => (await response.json()).voucherId),
  );
  expect(new Set(ids).size).toBe(1);
  expect(
    (
      await request.post("/api/finance/books", {
        data: { ...input, amountMinor: 12400 },
      })
    ).status(),
  ).toBe(409);
});

test("an employee session cannot open Finance or submit bookkeeping directly", async ({
  context,
  page,
  baseURL,
}) => {
  test.skip(
    !process.env.FINANCE_STAGING_EMPLOYEE,
    "Requires an employee from the isolated staging copy.",
  );
  const employee = JSON.parse(process.env.FINANCE_STAGING_EMPLOYEE!);
  const token = await new SignJWT({
    user_id: Number(employee.id),
    email: employee.email,
    token_version: Number(employee.token_version || 1),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.FINANCE_STAGING_SECRET));
  await context.clearCookies();
  await context.addCookies([
    { name: "ats_token", value: token, url: new URL(baseURL!).origin },
  ]);
  expect((await page.request.get("/api/finance/books")).status()).toBe(403);
  expect((await page.request.get("/api/finance/backup")).status()).toBe(403);
  expect(
    (
      await page.request.post("/api/finance/books", {
        data: { action: "entry", idempotencyKey: crypto.randomUUID() },
      })
    ).status(),
  ).toBe(403);
});
