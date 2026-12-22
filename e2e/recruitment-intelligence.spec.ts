import { expect, test } from "@playwright/test";

const mockReport = {
  bounds: { from: "2026-12-21", to: "2026-12-21" }, stale: false, lastSuccessAt: "2026-12-21T12:00:00Z",
  totals: { submissions: 2, candidates: 1, identifiedCandidates: 1, identityMissing: 0, pending: 1, overdue: 0, available: 1, noticeKnown: 1 },
  recruiters: [{ label: "Recruiter Fixture", count: 2 }], clients: [{ label: "Pilot Client", count: 2 }], roles: [],
  pipeline: [{ label: "SELECTED", count: 1 }], changes: [], issueCount: 0, statusTransitions: 0, followups: [], previousWeek: null,
  overdueHours: 48, atsWork: [],
};

test("opens Aasthix AI in the shared Chat shell and returns to conversations", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "ats_token", value: "synthetic-playwright-session", url: baseURL! }]);
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/me") return route.fulfill({
      json: { user: { id: 2, role: "recruiter", full_name: "Fictional Recruiter" }, permissions: { "chat.view": true, "candidates.view": true } },
    });
    if (url.pathname === "/api/recruitment-intelligence") {
      if (url.searchParams.get("view") === "availability") return route.fulfill({ json: { available: true } });
      if (url.searchParams.get("view") === "history") return route.fulfill({ json: { history: [] } });
      if (route.request().method() === "POST") return route.fulfill({ json: { report: mockReport, kind: "overview", period: "today" } });
      return route.fulfill({ json: { report: mockReport, manage: false, alerts: [] } });
    }
    return route.fulfill({ json: { conversations: [], inbox: [], events: [], recent_events: [], statuses: [] } });
  });
  await page.goto("/chat-app");
  await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Aasthix AI Recruitment intelligence/ }).click();
  await page.getByRole("button", { name: "Today's update", exact: true }).click();
  await expect(page.getByText("Pilot Client", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Ask Aasthix AI")).toBeInViewport();
  await page.getByRole("button", { name: "Back to conversations" }).click();
  const bot = page.getByRole("button", { name: /Aasthix AI Recruitment intelligence/ });
  await expect(bot).toBeInViewport();
  await expect(bot).toHaveAttribute("aria-pressed", "false");
  await page.goto("/recruitment-intelligence");
  await expect(page.getByRole("heading", { name: "Recruitment Intelligence", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: /^client$/i }).fill("Pilot");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("link", { name: "CSV", exact: true })).toHaveAttribute("href", /client=Pilot/);
});
