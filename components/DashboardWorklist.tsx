"use client";

import Link from "next/link";
import useSWR from "swr";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { INTERVIEWS_LIST_KEY, interviewMatchesPreset } from "@/lib/interviewWorklist";
import { UI } from "@/lib/ui";
import { atsIsoDate } from "@/lib/timezones";

type Interview = Parameters<typeof interviewMatchesPreset>[0];
type Approval = { id: number; job_id: number; job_title: string };

export default function DashboardWorklist({ permissions }: { permissions: Record<string, boolean> }) {
  const interviews = useSWR<Interview[]>(permissions["interviews.view"] && permissions["pipeline.view"] ? INTERVIEWS_LIST_KEY : null, dashboardFetcher, { refreshInterval: 60_000 });
  const aging = useSWR<unknown[]>(permissions["pipeline.view"] ? "/api/applications?aging=1" : null, dashboardFetcher, { refreshInterval: 60_000 });
  const approvals = useSWR<{ approvals: Approval[] }>(permissions["jobs.view"] ? "/api/approvals?status=pending" : null, dashboardFetcher);
  const now = Date.now();
  const today = atsIsoDate(now);
  const rows = [
    permissions["interviews.view"] && permissions["pipeline.view"] && { label: "Interviews today", detail: "Today in IST", href: "/interviews?preset=today", count: interviews.data?.filter(row => interviewMatchesPreset(row, "today", now)).length, error: interviews.error },
    permissions["interviews.view"] && permissions["pipeline.view"] && { label: "Interviews awaiting follow-up", detail: "Scheduled time has passed", href: "/interviews?preset=overdue", count: interviews.data?.filter(row => interviewMatchesPreset(row, "overdue", now)).length, error: interviews.error },
    permissions["pipeline.view"] && { label: "Pipeline aging", detail: "Open applications with no update for more than 7 days", href: "/pipeline?aging=1", count: aging.data?.length, error: aging.error },
  ];
  const links = [
    permissions["leave.approve_team"] && { label: "Leave approvals", href: `/leave?worklist=approvals&month=${today.slice(0, 7)}` },
    permissions["attendance.manage_all"] && { label: "Attendance corrections", href: `/attendance?date=${today}` },
    permissions["timesheet.view_all"] && { label: "Timesheet register", href: `/timesheet?date=${today}#timesheet-register` },
    permissions["payroll.run"] && { label: "Payroll approvals", href: "/hrms/payroll" },
    permissions["employee_directory.view_all"] && { label: "Employee profiles", href: "/hrms/employees" },
    permissions["employee_directory.view_self"] && { label: "My profile and requests", href: "/hrms/my-profile" },
  ];
  if (!rows.some(Boolean) && !links.some(Boolean) && !permissions["jobs.view"]) return null;

  return (
    <section className={`${UI.enterprise.elevatedCard} p-5`} aria-label="Work to review">
      <h2 className="text-lg font-semibold">Work to review</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(row => row && <Link key={row.href} href={row.href} className={`${UI.card} block p-4 hover:border-teal-500`}>
          <span className="block font-semibold">{row.label}</span>
          <span className="block text-sm text-[var(--ats-text-muted)]">{row.detail}</span>
          <span className="mt-2 block text-lg font-semibold">{row.error ? "Unavailable" : row.count ?? "…"}</span>
        </Link>)}
      </div>
      {permissions["jobs.view"] && <div className="mt-4">
        <h3 className="text-sm font-semibold">Pending job approvals</h3>
        {approvals.error ? <p className="text-sm">Couldn’t load approvals.</p> : !approvals.data ? <p className="text-sm">Loading approvals…</p>
          : approvals.data.approvals.length ? <ul className="mt-2 flex flex-wrap gap-2">
            {approvals.data.approvals.slice(0, 5).map(row => <li key={row.id}><Link href={`/jobs/${row.job_id}#job-approvals`} className={UI.secondaryButton}>{row.job_title}</Link></li>)}
            {approvals.data.approvals.length > 5 && <li><Link href="/jobs?status=Pending+Approval" className={UI.secondaryButton}>View pending jobs</Link></li>}
          </ul> : <p className="text-sm text-[var(--ats-text-muted)]">No pending requests for your jobs.</p>}
      </div>}
      {links.some(Boolean) && <div className="mt-4 flex flex-wrap gap-2">
        {links.map(link => link && <Link key={link.href} href={link.href} className={UI.secondaryButton}>{link.label}</Link>)}
      </div>}
    </section>
  );
}
