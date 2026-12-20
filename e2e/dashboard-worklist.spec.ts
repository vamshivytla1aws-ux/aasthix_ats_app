import { expect, test } from "@playwright/test";
import { atsIsoDate } from "../lib/timezones";

test("today’s dashboard interview count opens the same filtered records", async ({ page, context, baseURL }) => {
  test.setTimeout(90_000);
  await context.addCookies([{ name: "ats_token", value: "test", url: new URL(baseURL!).origin }]);
  const today = atsIsoDate();
  const interview = {
    id: 1, candidate_id: 1, candidate_full_name: "Sample Interview", job_id: 1, job_title: "Developer",
    stage: "Interview", interview_scheduled: true, interview_substatus: "scheduled",
    interview_datetime: `${today}T13:00:00+05:30`,
  };
  await page.route("**/api/**", async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    const response = ({
      "/api/auth/me": { user: { id: 1, full_name: "Test Recruiter", role: "recruiter" }, permissions: {
        "dashboard.view": true, "interviews.view": true, "pipeline.view": true, "jobs.view": true, "candidates.view": true,
      } },
      "/api/applications": searchParams.has("aging") ? [] : [interview],
      "/api/approvals": { approvals: [] },
      "/api/jobs": [],
      "/api/candidates": [],
      "/api/settings/calendar": { shared_google: { connected: true } },
      "/api/interviews/alerts": { alerts: [] },
    } as Record<string, unknown>)[pathname] ?? {};
    await route.fulfill({ json: response });
  });
  await page.goto("/dashboard");
  const link = page.getByRole("region", { name: "Work to review" }).getByRole("link", { name: /Interviews today/ });
  await expect(link).toContainText("1");
  await link.click();
  await expect(page).toHaveURL(/\/interviews\?preset=today$/, { timeout: 30_000 });
  await expect(page.getByText("1 interview in this view")).toBeVisible();
  await expect(page.getByText("Shared Google Calendar connected")).toBeVisible();
});
