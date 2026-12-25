import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultSlaSettings, slaSettingsSchema } from "@/lib/slaSettings";

const ROOT = process.cwd();
function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 4A — SLA Settings Validation", () => {
  it("provides sane defaults and validates bounds", () => {
    const def = defaultSlaSettings();
    expect(def.stale_in_stage_days).toBe(7);
    expect(def.interview_overdue_hours).toBe(2);
    expect(def.source).toBe("default");
    expect(slaSettingsSchema.parse({ stale_in_stage_days: 14, interview_overdue_hours: 6 })).toEqual({
      stale_in_stage_days: 14,
      interview_overdue_hours: 6,
    });
    expect(() => slaSettingsSchema.parse({ stale_in_stage_days: 0, interview_overdue_hours: 2 })).toThrow();
    expect(() => slaSettingsSchema.parse({ stale_in_stage_days: 7, interview_overdue_hours: 999 })).toThrow();
  });
});

describe("Phase 4A — Migration & Module Invariants", () => {
  it("ships idempotent migration 0121_phase4a_core.sql", () => {
    const sql = read("migrations/0121_phase4a_core.sql");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS sla_settings/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS cron_job_runs/i);
    expect(sql).toMatch(/timesheet_headers_status_check/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS performance_peer_feedback/i);
  });

  it("wires Command Palette, ? shortcut, and clients search scope", () => {
    const nav = read("components/MegaMenuNavbar.tsx");
    expect(nav).toMatch(/CommandPalette/);
    expect(nav).toMatch(/\/admin\/audit/);
    expect(nav).toMatch(/event\.key === "\?"/);

    const searchRoute = read("app/api/search/route.ts");
    expect(searchRoute).toMatch(/scopeRaw === "clients"/);
    expect(searchRoute).toMatch(/vendors\.view/);
  });

  it("wires Admin Audit Explorer, SLA Rules, /api/health, and Cron Heartbeats", () => {
    const auditApi = read("app/api/admin/audit-events/route.ts");
    expect(auditApi).toMatch(/toCsv/);
    expect(auditApi).toMatch(/LEFT JOIN users u/);
    expect(auditApi).toMatch(/private, no-store/);

    const slaApi = read("app/api/dashboard/sla/route.ts");
    expect(slaApi).toMatch(/getSlaSettings/);

    const healthApi = read("app/api/health/route.ts");
    expect(healthApi).toMatch(/redisPing/);
    expect(healthApi).toMatch(/SELECT 1/);

    const attCron = read("app/api/cron/attendance-close-day/route.ts");
    const renCron = read("app/api/cron/client-renewal-emails/route.ts");
    const payCron = read("app/api/cron/payslips-monthly/route.ts");
    expect(attCron).toMatch(/runWithCronHeartbeat/);
    expect(renCron).toMatch(/runWithCronHeartbeat/);
    expect(payCron).toMatch(/runWithCronHeartbeat/);
  });

  it("wires Job Cloning, Candidate Comparison, and Saved Views", () => {
    const cloneApi = read("app/api/jobs/[id]/clone/route.ts");
    expect(cloneApi).toMatch(/jobAccessPredicate/);
    expect(cloneApi).toMatch(/SAVEPOINT \$\{label\}/);
    expect(cloneApi).toMatch(/"sp_rounds"/);
    expect(cloneApi).toMatch(/job_interview_questions/);

    const jobDetail = read("app/(dashboard)/jobs/[id]/page.tsx");
    expect(jobDetail).toMatch(/handleClone/);
    expect(jobDetail).toMatch(/\/api\/jobs\/\$\{jobId\}\/clone/);

    const cands = read("app/(dashboard)/candidates/page.tsx");
    expect(cands).toMatch(/CandidateCompareModal/);
    expect(cands).toMatch(/\/api\/user\/saved-views\?page=candidates/);

    const jobs = read("app/(dashboard)/jobs/page.tsx");
    expect(jobs).toMatch(/\/api\/user\/saved-views\?page=jobs/);
  });

  it("wires Org Chart, Team Leave Grid, Weekly Timesheet Approval, and Performance 360", () => {
    const orgApi = read("app/api/hrms/org-chart/route.ts");
    expect(orgApi).toMatch(/reporting_manager_user_id/);
    expect(orgApi).toMatch(/private, no-store/);

    const orgPage = read("app/(dashboard)/hrms/org-chart/page.tsx");
    expect(orgPage).toMatch(/buildTree/);

    const leavePage = read("app/(dashboard)/leave/page.tsx");
    expect(leavePage).toMatch(/TeamLeaveGrid/);
    expect(leavePage).toMatch(/team-grid/);

    const timesheetLib = read("lib/timesheet.ts");
    expect(timesheetLib).toMatch(/getTimesheetWeek/);
    expect(timesheetLib).toMatch(/approved/);

    const perfApi = read("app/api/hrms/performance/route.ts");
    expect(perfApi).toMatch(/peer_feedback/);
    expect(perfApi).toMatch(/self_review/);
    expect(perfApi).toMatch(/direct reports/i);
  });
});
