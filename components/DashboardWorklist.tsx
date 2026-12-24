"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { RefreshCw } from "lucide-react";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
import { atsIsoDate } from "@/lib/timezones";

export const DASHBOARD_WORKLIST_KEY = "/api/dashboard/worklist";

type DashboardWorklistPayload = {
  timezone: string;
  generated_at: string;
  interviews: {
    allowed: boolean;
    today: number;
    live: number;
    overdue_sla: number;
    awaiting_followup: number;
    overdue_hours_threshold: number;
  };
  aging: {
    allowed: boolean;
    count: number;
    threshold_days: number;
  };
  approvals: {
    allowed: boolean;
    count: number;
    items: Array<{ id: number; job_id: number; job_title: string }>;
  };
  partial_errors: string[];
};

export default function DashboardWorklist({ permissions }: { permissions: Record<string, boolean> }) {
  const [today, setToday] = useState(() => atsIsoDate(Date.now()));
  useEffect(() => {
    const id = window.setInterval(() => setToday(atsIsoDate(Date.now())), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const canInterviews = permissions["interviews.view"] === true;
  const canPipeline = permissions["pipeline.view"] === true;
  const canApprovals = permissions["approvals.manage"] === true;
  const shouldFetchWorklist = canInterviews || canPipeline || canApprovals;

  const { data, error, isLoading, isValidating, mutate } = useSWR<DashboardWorklistPayload>(
    shouldFetchWorklist ? DASHBOARD_WORKLIST_KEY : null,
    dashboardFetcher,
    { refreshInterval: 60_000, refreshWhenHidden: false },
  );

  const interviewsError = Boolean(error) || Boolean(data?.partial_errors?.includes("interviews"));
  const agingError = Boolean(error) || Boolean(data?.partial_errors?.includes("aging"));
  const approvalsError = Boolean(error) || Boolean(data?.partial_errors?.includes("approvals"));

  const rows: Array<{
    label: string;
    detail: string;
    href: string;
    count: number | undefined;
    error: boolean;
    sublabel?: string;
  }> = [];

  if (canInterviews) {
    rows.push({
      label: "Interviews today",
      detail: data?.interviews.live ? `Today in IST · ${data.interviews.live} live now` : "Today in IST",
      href: "/interviews?preset=today",
      count: data?.interviews.today,
      error: interviewsError,
    });
    rows.push({
      label: "Interviews awaiting follow-up",
      detail: data
        ? `Past scheduled time (${data.interviews.overdue_sla} over ${data.interviews.overdue_hours_threshold}h SLA)`
        : "Scheduled time has passed",
      href: "/interviews?preset=overdue",
      count: data?.interviews.awaiting_followup,
      error: interviewsError,
    });
  }

  if (canPipeline) {
    rows.push({
      label: "Pipeline aging",
      detail: data
        ? `Open apps untouched for ${data.aging.threshold_days}+ days`
        : "Open applications past SLA threshold",
      href: "/pipeline?aging=1",
      count: data?.aging.count,
      error: agingError,
    });
  }

  const links = [
    permissions["leave.approve_team"] === true && { label: "Leave approvals", href: `/leave?worklist=approvals&month=${today.slice(0, 7)}` },
    (permissions["attendance_corrections.manage"] === true || permissions["attendance.manage_all"] === true) && {
      label: "Attendance corrections",
      href: `/attendance?date=${today}`,
    },
    permissions["timesheet.view_all"] === true && { label: "Timesheet register", href: `/timesheet?date=${today}#timesheet-register` },
    (permissions["payroll.approve"] === true || permissions["payroll.run"] === true) && {
      label: "Payroll approvals",
      href: "/hrms/approvals",
    },
    permissions["employee_directory.view_all"] === true && { label: "Employee profiles", href: "/hrms/employees" },
    permissions["employee_directory.view_self"] === true && { label: "My profile", href: "/hrms/my-profile" },
  ].filter(Boolean) as Array<{ label: string; href: string }>;

  if (!rows.length && !links.length && !canApprovals) return null;

  return (
    <section
      className={`${UI.enterprise.elevatedCard} p-5`}
      aria-label="Work to review"
      aria-busy={isLoading || isValidating}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-[var(--ats-text)]">Work to review</h2>
        {shouldFetchWorklist && error ? (
          <button
            type="button"
            onClick={() => void mutate()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ats-border)] px-2.5 py-1 text-xs font-semibold text-[var(--ats-text)] hover:bg-[var(--ats-bg-panel)]"
          >
            <RefreshCw className="h-3 w-3" aria-hidden />
            Retry
          </button>
        ) : null}
      </div>

      {rows.length > 0 ? (
        <div className={`mt-3 grid gap-3 sm:grid-cols-2 ${rows.length >= 3 ? "lg:grid-cols-3" : "lg:grid-cols-2"}`}>
          {rows.map((row) => (
            <Link
              key={row.href}
              href={row.href}
              className="group block rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-4 transition hover:border-[var(--ats-primary)] hover:bg-[var(--ats-selection)]/40"
            >
              <span className="block text-sm font-semibold text-[var(--ats-text)]">{row.label}</span>
              <span className="mt-0.5 block text-xs text-[var(--ats-text-muted)]">{row.detail}</span>
              <span
                className={`mt-2 block text-2xl font-semibold tracking-tight ${
                  row.error ? "text-sm font-medium text-[var(--ats-danger)]" : "text-[var(--ats-text)]"
                }`}
              >
                {row.error ? "Unavailable" : row.count !== undefined ? row.count : "…"}
              </span>
            </Link>
          ))}
        </div>
      ) : null}

      {canApprovals ? (
        <div className="mt-4">
          <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--ats-text-soft)]">
            Pending job approvals for you
          </h3>
          {approvalsError ? (
            <div role="alert" className="mt-1.5 flex items-center gap-2 text-sm text-[var(--ats-danger)]">
              <span>Couldn’t load approvals.</span>
              <button type="button" onClick={() => void mutate()} className="underline hover:no-underline">
                Retry
              </button>
            </div>
          ) : !data ? (
            <p className="mt-1.5 text-sm text-[var(--ats-text-muted)]">Loading approvals…</p>
          ) : data.approvals.items.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {data.approvals.items.map((row) => (
                <li key={row.id}>
                  <Link href={`/jobs/${row.job_id}#job-approvals`} className={UI.secondaryButton + " py-1.5 text-xs"}>
                    {row.job_title}
                  </Link>
                </li>
              ))}
              {data.approvals.count > data.approvals.items.length ? (
                <li>
                  <Link href="/jobs?status=Pending+Approval" className={UI.secondaryButton + " py-1.5 text-xs"}>
                    View all ({data.approvals.count})
                  </Link>
                </li>
              ) : null}
            </ul>
          ) : (
            <p className="mt-1.5 text-sm text-[var(--ats-text-muted)]">No approvals waiting on you.</p>
          )}
        </div>
      ) : null}

      {links.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--ats-border-subtle)] pt-3">
          {links.map((link) => (
            <Link key={link.href} href={link.href} className={UI.secondaryButton + " py-1.5 text-xs"}>
              {link.label}
            </Link>
          ))}
        </div>
      ) : null}
    </section>
  );
}
