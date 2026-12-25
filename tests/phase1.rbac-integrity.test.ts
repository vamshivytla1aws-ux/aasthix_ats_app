import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { csvSafeCell } from "@/lib/security";
import { toCsv } from "@/lib/hrms/csv";
import { isNavItemVisible } from "@/lib/dashboardNavConfig";
import { PERMISSION_CATALOG } from "@/lib/permissionCatalog";
import { BOARD_PERMISSION_KEYS, baselineForRole } from "@/lib/rbac";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Phase 1 — RBAC, nav fail-closed & permission catalog", () => {
  it("fails closed in isNavItemVisible when permission key is missing or false", () => {
    expect(isNavItemVisible({ permissionKey: "jobs.view" }, "recruiter", {})).toBe(false);
    expect(isNavItemVisible({ permissionKey: "jobs.view" }, "recruiter", { "jobs.view": false })).toBe(false);
    expect(isNavItemVisible({ permissionKey: "jobs.view" }, "recruiter", { "jobs.view": true })).toBe(true);
    expect(isNavItemVisible({}, "recruiter", {})).toBe(true);
  });

  it("covers every BOARD_PERMISSION_KEY in PERMISSION_CATALOG", () => {
    const catalogKeys = new Set<string>();
    for (const mod of PERMISSION_CATALOG) {
      for (const k of mod.view) catalogKeys.add(k);
      for (const k of mod.manage) catalogKeys.add(k);
      for (const k of mod.advanced ?? []) catalogKeys.add(k);
    }
    const missing = BOARD_PERMISSION_KEYS.filter((k) => !catalogKeys.has(k));
    expect(missing).toEqual([]);
  });

  it("labels legacy vendors.* permission keys as Clients", () => {
    const clientsMod = PERMISSION_CATALOG.find((m) => m.id === "clients");
    expect(clientsMod?.label).toBe("Clients");
    expect(clientsMod?.view).toContain("vendors.view");
    expect(clientsMod?.manage).toContain("vendors.manage");
  });

  it("grants baseline self/all HRMS keys to HR and self-service keys to hiring_manager", () => {
    const hr = baselineForRole("hr");
    for (const key of [
      "employee_directory.view_self",
      "documents.view_self",
      "onboarding_exit.view_self",
      "attendance.view_self",
      "attendance.manage_self",
      "timesheet.view_self",
      "timesheet.manage_self",
      "timesheet.view_all",
      "timesheet.manage_all",
      "performance.view_self",
    ] as const) {
      expect(hr[key]).toBe(true);
    }

    const hm = baselineForRole("hiring_manager");
    for (const key of [
      "employee_directory.view_self",
      "documents.view_self",
      "onboarding_exit.view_self",
      "performance.view_self",
      "salary.view",
    ] as const) {
      expect(hm[key]).toBe(true);
    }
  });
});

describe("Phase 1 — CSV formula-injection neutralization", () => {
  it("neutralizes leading formula characters in csvSafeCell", () => {
    expect(csvSafeCell("=1+1")).toBe('"\'=1+1"');
    expect(csvSafeCell("+cmd|' /C calc'!A0")).toBe('"\'+cmd|\' /C calc\'!A0"');
    expect(csvSafeCell("-1+2")).toBe('"\'-1+2"');
    expect(csvSafeCell("@SUM(A1:A2)")).toBe('"\'@SUM(A1:A2)"');
    expect(csvSafeCell("  =HYPERLINK()")).toBe('"\'  =HYPERLINK()"');
    expect(csvSafeCell("\t=1+1")).toBe('"\'\t=1+1"');
    expect(csvSafeCell('safe "text"')).toBe('"safe ""text"""');
  });

  it("neutralizes formula characters in server toCsv()", () => {
    const csv = toCsv([{ name: "=CMD()", note: "hello" }]);
    expect(csv).toContain("\"'=CMD()\"");
    expect(csv).toContain("hello");
  });

  it("uses csvSafeCell in client CSV exporters", () => {
    for (const rel of [
      "components/table/DataTable.tsx",
      "components/JobList.tsx",
      "components/enterprise/ModuleDataTable.tsx",
      "app/(dashboard)/interviews/page.tsx",
    ]) {
      expect(read(rel)).toContain("csvSafeCell");
    }
  });
});

describe("Phase 1 — Data-scoping & core data-integrity invariants", () => {
  it("scopes candidate and job CRUD routes with access predicates and parsePositiveInt", () => {
    for (const rel of [
      "app/api/candidates/route.ts",
      "app/api/candidates/[id]/route.ts",
      "app/api/candidates/[id]/gdpr/route.ts",
      "app/api/candidates/[id]/resume/route.ts",
    ]) {
      const src = read(rel);
      expect(src).toContain("candidateAccessPredicate");
      expect(src).toContain("parsePositiveInt");
    }
    for (const rel of [
      "app/api/jobs/[id]/route.ts",
      "app/api/jobs/bulk-delete/route.ts",
      "app/api/jobs/[id]/interview-questions/route.ts",
      "app/api/jobs/[id]/interview-rounds/route.ts",
      "app/api/jobs/[id]/send-jd/route.ts",
      "app/api/jobs/[id]/stats/route.ts",
    ]) {
      const src = read(rel);
      expect(src).toMatch(/job(?:Access|Edit)Predicate/);
      expect(src).toContain("parsePositiveInt");
    }
  });

  it("scopes search, SLA, alerts, approvals, scorecards, onboarding, and attendance summary", () => {
    expect(read("app/api/search/route.ts")).toContain("candidateAccessPredicate");
    expect(read("app/api/dashboard/sla/route.ts")).toContain("interview_substatus");
    expect(read("app/api/interviews/alerts/route.ts")).toContain("applicationAccessPredicate");
    expect(read("app/api/approvals/route.ts")).toContain("jobAccessPredicate");
    expect(read("app/api/interviews/scorecard/route.ts")).toContain("applicationAccessPredicate");
    expect(read("app/api/interviews/scorecard-template/route.ts")).toContain("jobAccessPredicate");
    expect(read("app/api/applications/[id]/onboarding/route.ts")).toContain("applicationAccessPredicate");
    expect(read("app/api/applications/[id]/onboarding/send/route.ts")).toContain("id <> $2");
    expect(read("app/api/attendance/summary/route.ts")).toContain('requirePermission("attendance.view_all")');
  });

  it("protects leave accrual/decisions, attendance shift rules, and CTC payroll_package", () => {
    const leaveSrc = read("lib/leave.ts");
    expect(leaveSrc).toContain("FOR UPDATE");
    expect(leaveSrc).toContain("pool.connect()");

    const attSrc = read("lib/attendance.ts");
    expect(attSrc).toContain("attendance_shift_rules");
    expect(attSrc).toContain("holiday_calendar");
    expect(attSrc).toContain("leave_requests");

    const rulesSrc = read("lib/hrms/attendanceRules.ts");
    expect(rulesSrc).toContain("pool.connect()");

    const ctcSrc = read("app/api/hrms/ctc/[employeeId]/route.ts");
    expect(ctcSrc).toContain("payroll_package");
  });

  it("shares useAuthSession across shell auth consumers and guards calendar settings", () => {
    for (const rel of [
      "components/ChatBadge.tsx",
      "components/MegaMenuNavbar.tsx",
      "components/AccessGate.tsx",
      "components/hrms/EmployeeWorkspaceBoundary.tsx",
    ]) {
      expect(read(rel)).toContain("useAuthSession");
    }
    expect(read("app/api/settings/calendar/route.ts")).toContain("team_calendar.view");
  });

  it("uses IST date defaults in attendance, team-calendar, and timesheet pages", () => {
    expect(read("app/(dashboard)/attendance/page.tsx")).toContain("atsIsoDate");
    expect(read("app/(dashboard)/team-calendar/page.tsx")).toContain("atsIsoDate");
    expect(read("app/(dashboard)/timesheet/page.tsx")).toContain("atsIsoDate");
  });
});
