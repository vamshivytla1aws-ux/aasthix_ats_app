"use client";

import Link from "next/link";
import useSWR from "swr";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import HrmsSelfServiceHome from "@/components/hrms/HrmsSelfServiceHome";
import { AnimatedCount, SkeletonShimmer } from "@/components/ui/MotionPrimitives";
import { UI } from "@/lib/ui";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { isHrmsSelfOnly } from "@/lib/hrms/accessRoles";

const MAIN = [
  { href: "/hrms/approvals", title: "Approvals Inbox", text: "Review leave, WFH, corrections, bank-ID updates, claims, and exits in one queue.", permission: "employee_directory.view_all" },
  { href: "/hrms/employees", title: "Employees & Payslips", text: "Add an employee, save salary details, set up login and generate payslips.", permission: "employee_directory.view_all" },
  { href: "/leave", title: "Leave", text: "Review leave requests and manage balances.", permission: "leave.view_self" },
  { href: "/attendance", title: "Attendance", text: "View attendance and check-ins.", permission: "attendance.view_all" },
  { href: "/hrms/documents", title: "Documents", text: "Manage offer letters, employee records and certificates.", permission: "documents.view_all" },
];
const MORE = [
  { href: "/hrms/payroll", title: "Payroll approvals", permission: "payroll.run" },
  { href: "/hrms/ctc", title: "Salary history", permission: "salary.manage" },
  { href: "/hrms/attendance-rules", title: "Attendance settings", permission: "attendance_rules.manage" },
  { href: "/hrms/onboarding-exit", title: "Onboarding & exit", permission: "onboarding_exit.view_all" },
  { href: "/hrms/performance", title: "Performance", permission: "performance.view_all" },
  { href: "/timesheet", title: "Timesheets", permission: "timesheet.view_all" },
  { href: "/hrms/org-chart", title: "Org Chart", permission: "employee_directory.view_self" },
  { href: "/hrms/assets", title: "Asset Register", permission: "employee_directory.view_self" },
  { href: "/hrms/reimbursements", title: "Reimbursements & Loans", permission: "leave.view_self" },
  { href: "/team-calendar", title: "Team calendar", permission: "team_calendar.view" },
];

type HrmsAnomaly = {
  id: string;
  severity: "warning" | "critical" | "info";
  title: string;
  detail: string;
  href: string;
};

type SummaryPayload = {
  summary?: {
    anomalies?: HrmsAnomaly[];
    pending_approvals?: { total?: number; leave?: number; wfh?: number; attendance_corrections?: number; onboarding_exit?: number; reimbursements?: number; bank_changes?: number } | number;
    setup_gaps?: { total?: number; missing_manager?: number; incomplete_profiles?: number } | number;
    compliance?: { expiring_documents_30d?: number; missing?: number };
    payroll?: { month?: number; year?: number; status?: string };
    diagnostics?: { status?: string; missing_tables?: string[]; missing_columns?: string[] };
  };
};

export default function HrmsHomePage() {
  const { data: me, error } = useSWR<{ user?: { role?: string }; permissions?: Record<string, boolean> }>("/api/auth/me", dashboardFetcher);
  const permissions = me?.permissions || {};
  const isStrictAdmin = me?.user?.role === "admin" || me?.user?.role === "workspace_owner";
  const admin = me?.user?.role && !isHrmsSelfOnly(me.user.role)
    && ["employee_directory.manage", "salary.manage", "payroll.run"].some((key) => permissions[key]);
  const summarySwr = useSWR<SummaryPayload>(
    admin ? "/api/hrms/summary" : null,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  if (error) return <p role="alert" className="p-4 text-sm text-rose-700">Unable to load HRMS access. Please refresh and try again.</p>;
  if (!me) {
    return (
      <div className="space-y-4 p-6">
        <SkeletonShimmer className="h-7 w-40" />
        <div className="grid gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 space-y-2">
              <SkeletonShimmer className="h-3 w-24" />
              <SkeletonShimmer className="h-7 w-14" />
            </div>
          ))}
        </div>
        <SkeletonShimmer className="h-28 w-full rounded-2xl" />
      </div>
    );
  }
  const summary = summarySwr.data?.summary;
  const pendingTotal =
    typeof summary?.pending_approvals === "number"
      ? summary.pending_approvals
      : Number(summary?.pending_approvals?.total ?? 0);
  const setupGapsTotal =
    typeof summary?.setup_gaps === "number"
      ? summary.setup_gaps
      : Number(summary?.setup_gaps?.total ?? ((summary?.setup_gaps?.missing_manager ?? 0) + (summary?.setup_gaps?.incomplete_profiles ?? 0)));
  const docsAlertTotal = Number(summary?.compliance?.expiring_documents_30d ?? summary?.compliance?.missing ?? 0);

  return <AccessGate permissionKey="dashboard.view">
    {!admin ? <HrmsSelfServiceHome /> : <ModulePageFrame title="HRMS" subtitle="Manage your people and monthly pay in one place.">
      {summary ? (
        <div className="mb-5 grid gap-3 sm:grid-cols-4">
          <Link href="/hrms/approvals" className={UI.card + " p-4 transition hover:-translate-y-0.5 hover:border-teal-500"}>
            <div className="text-xs uppercase text-[var(--ats-text-soft)]">Pending approvals</div>
            <div className="mt-1 text-2xl font-semibold"><AnimatedCount value={pendingTotal} /></div>
          </Link>
          <Link href="/hrms/employees" className={UI.card + " p-4 transition hover:-translate-y-0.5 hover:border-teal-500"}>
            <div className="text-xs uppercase text-[var(--ats-text-soft)]">Setup gaps</div>
            <div className="mt-1 text-2xl font-semibold"><AnimatedCount value={setupGapsTotal} /></div>
          </Link>
          <Link href="/hrms/documents" className={UI.card + " p-4 transition hover:-translate-y-0.5 hover:border-teal-500"}>
            <div className="text-xs uppercase text-[var(--ats-text-soft)]">Docs expiring / due</div>
            <div className="mt-1 text-2xl font-semibold"><AnimatedCount value={docsAlertTotal} /></div>
          </Link>
          <Link href="/hrms/payroll" className={UI.card + " p-4 transition hover:-translate-y-0.5 hover:border-teal-500"}>
            <div className="text-xs uppercase text-[var(--ats-text-soft)]">Payroll ({summary.payroll?.month}/{summary.payroll?.year})</div>
            <div className="mt-1 text-2xl font-semibold capitalize">{summary.payroll?.status || "draft"}</div>
          </Link>
        </div>
      ) : summarySwr.error ? (
        <p role="alert" className="mb-4 text-xs text-rose-700">Could not load HRMS summary metrics.</p>
      ) : null}
      {summary?.anomalies && summary.anomalies.length > 0 ? (
        <div className="mb-5 space-y-2 rounded-2xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-800/60 dark:bg-amber-950/25">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-300">
            Operational health alerts ({summary.anomalies.length})
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {summary.anomalies.map((a) => (
              <Link
                key={a.id}
                href={a.href}
                className="rounded-xl border border-amber-200/80 bg-white/90 px-3 py-2 text-xs transition hover:border-teal-500 dark:border-amber-900/50 dark:bg-slate-900/80"
              >
                <div className={`font-semibold ${a.severity === "critical" ? "text-rose-700 dark:text-rose-300" : a.severity === "warning" ? "text-amber-800 dark:text-amber-200" : "text-slate-800 dark:text-slate-200"}`}>
                  {a.title}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">{a.detail}</div>
              </Link>
            ))}
          </div>
        </div>
      ) : null}
      {summary?.diagnostics?.status === "warning" ? (
        <div role="alert" className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          Schema drift detected: missing {[...(summary.diagnostics.missing_tables || []), ...(summary.diagnostics.missing_columns || [])].join(", ")}. Run pending migrations before running payroll.
        </div>
      ) : null}
      <div className={UI.card + " p-5 mb-5"}>
        <h2 className="font-semibold">Start with the employee</h2>
        <p className="mt-2 text-sm text-[var(--ats-text-muted)]">Add employee → save salary setup → enable employee login → generate payslip.</p>
        <p className="mt-2 text-sm text-[var(--ats-text-muted)]">Employee details and salary setup are saved once. Each month, enter the days and preview the payslip.</p>
        <Link href="/employee/login" className="mt-3 inline-block text-sm text-teal-700 underline">Employee sign-in page</Link>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {MAIN.filter((item) => permissions[item.permission]).map((item) => <Link key={item.href} href={item.href} className={UI.card + " p-5 hover:border-teal-500"}>
          <h2 className="font-semibold">{item.title}</h2><p className="mt-2 text-sm text-[var(--ats-text-muted)]">{item.text}</p>
        </Link>)}
        {isStrictAdmin ? (
          <Link href="/hrms/invoices" className={UI.card + " p-5 hover:border-teal-500"}>
            <h2 className="font-semibold">Client Invoices</h2>
            <p className="mt-2 text-sm text-[var(--ats-text-muted)]">Admin-only monthly Tax Invoices (18% IGST) with absent-day proration and Tally-format PDFs.</p>
          </Link>
        ) : null}
      </div>
      <details className={UI.card + " mt-5 p-5"}><summary className="cursor-pointer font-semibold">More HR tools</summary>
        <div className="mt-4 flex flex-wrap gap-3">{MORE.filter((item) => permissions[item.permission]).map((item) => <Link href={item.href} key={item.href} className={UI.secondaryButton}>{item.title}</Link>)}</div>
      </details>
    </ModulePageFrame>}
  </AccessGate>;
}
