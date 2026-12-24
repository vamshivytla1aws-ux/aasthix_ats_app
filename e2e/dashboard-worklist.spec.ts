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
      "/api/dashboard/worklist": {
        timezone: "Asia/Kolkata",
        generated_at: new Date().toISOString(),
        interviews: { allowed: true, today: 1, live: 0, overdue_sla: 0, awaiting_followup: 0, overdue_hours_threshold: 2 },
        aging: { allowed: true, count: 0, threshold_days: 7 },
        approvals: { allowed: false, count: 0, items: [] },
        partial_errors: [],
      },
      "/api/dashboard/summary": {
        jobs: { open: 1, closed: 0, draft: 0, pending_approval: 0, on_hold: 0, filled: 0, allowed: true },
        candidates: { total: 1, allowed: true },
        applications: {
          total: 1, active_total: 1, unknown_stage_count: 0,
          per_stage: { Applied: 0, Screening: 0, "Screening Failed": 0, Interview: 1, Selected: 0, Rejected: 0 },
          conversion_rate: 0, conversion_denominator: "total_applications", allowed: true,
        },
        partial_errors: [],
      },
      "/api/dashboard/sla": {
        stale_in_stage_over_days: 0, stale_days_threshold: 7,
        interview_overdue_after_hours: 0, interview_stale_hours_threshold: 2,
        combined_at_risk: 0,
      },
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
