"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { ArrowRight, Clock3, LogIn, LogOut, RefreshCw } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { ATS_TIMEZONE } from "@/lib/timezones";
import { UI } from "@/lib/ui";
import StatusBadge from "@/components/enterprise/StatusBadge";

export const DASHBOARD_ATTENDANCE_KEY = "/api/attendance/me?slim=1";

type AttendanceMeResponse = {
  today: string;
  active_session: boolean;
  record: {
    status: "present" | "late" | "absent";
    first_check_in_at: string | null;
    last_check_out_at: string | null;
    total_minutes: number;
  } | null;
  settings: {
    company_timezone: string;
    start_time_local: string;
    grace_minutes: number;
  };
};

function formatDateTime(value: string | null | undefined, timeZone?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: timeZone || ATS_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: ATS_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short",
    }).format(date);
  }
}

function formatMinutes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0h 0m";
  const hours = Math.floor(value / 60);
  const mins = value % 60;
  return `${hours}h ${mins}m`;
}

export default function DashboardAttendanceCard({ canRecord = false }: { canRecord?: boolean }) {
  const { data, error, isLoading, isValidating, mutate } = useSWR<AttendanceMeResponse>(
    DASHBOARD_ATTENDANCE_KEY,
    dashboardFetcher,
    {
      refreshInterval: 60_000,
      refreshWhenHidden: false,
      revalidateOnFocus: false,
    },
  );
  const [busy, setBusy] = useState<"checkin" | "checkout" | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; tone: "success" | "error" } | null>(null);

  const derivedStatus = useMemo(() => {
    if (!data?.record) return "Not recorded";
    return data.record.status.replace(/_/g, " ");
  }, [data]);

  async function runAction(kind: "checkin" | "checkout") {
    setBusy(kind);
    setFeedback(null);
    try {
      await apiFetchJson(`/api/attendance/${kind === "checkin" ? "check-in" : "check-out"}`, { method: "POST" });
      setFeedback({
        text: kind === "checkin" ? "Checked in for today." : "Checked out successfully.",
        tone: "success",
      });
      void mutate();
    } catch (err) {
      const text = err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Attendance action failed.";
      setFeedback({ text, tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  const timeZone = data?.settings?.company_timezone || ATS_TIMEZONE;

  return (
    <section className={UI.enterprise.metricCard + " h-full"} aria-busy={isLoading || isValidating}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--ats-text-soft)]">
            Attendance
          </h2>
          <p className="mt-1.5 text-lg font-semibold text-[var(--ats-text)]">Today’s check-in desk</p>
          <p className="mt-0.5 text-sm text-[var(--ats-text-muted)]">
            {data?.settings ? `${timeZone} · Start ${data.settings.start_time_local}` : "Daily shift tracking"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/attendance"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[var(--ats-primary)] hover:bg-[var(--ats-selection)]"
          >
            Open attendance
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] text-[var(--ats-primary)]">
            <Clock3 className="h-5 w-5" aria-hidden />
          </div>
        </div>
      </div>

      {isLoading && !data ? (
        <div className="mt-4 text-sm text-[var(--ats-text-muted)]">Loading attendance…</div>
      ) : error || !data?.settings ? (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color:rgb(182_65_79_/_0.3)] bg-[color:rgb(182_65_79_/_0.08)] px-3 py-2.5 text-sm text-[var(--ats-danger)]">
          <span>Unable to load attendance right now.</span>
          <button type="button" onClick={() => void mutate()} className={UI.secondaryButton + " py-1.5 text-xs"}>
            Retry
          </button>
        </div>
      ) : (
        <>
          <div className="mt-4 flex items-center gap-2">
            <StatusBadge status={derivedStatus} />
            {data.active_session ? <span className="text-xs text-[var(--ats-text-muted)]">Session active</span> : null}
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ats-text-soft)]">Check in</div>
              <div className="mt-1 font-semibold text-[var(--ats-text)]">{formatDateTime(data.record?.first_check_in_at, timeZone)}</div>
            </div>
            <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ats-text-soft)]">Check out</div>
              <div className="mt-1 font-semibold text-[var(--ats-text)]">{formatDateTime(data.record?.last_check_out_at, timeZone)}</div>
            </div>
            <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ats-text-soft)]">Worked</div>
              <div className="mt-1 font-semibold text-[var(--ats-text)]">{formatMinutes(data.record?.total_minutes ?? 0)}</div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {canRecord ? (
              <>
                <button
                  type="button"
                  onClick={() => void runAction("checkin")}
                  disabled={busy !== null || Boolean(data.record?.first_check_in_at)}
                  className={UI.primaryButton + " py-2 text-sm"}
                >
                  <LogIn className="h-4 w-4" aria-hidden />
                  {busy === "checkin" ? "Checking in…" : "Check in"}
                </button>
                <button
                  type="button"
                  onClick={() => void runAction("checkout")}
                  disabled={busy !== null || !data.record?.first_check_in_at || Boolean(data.record?.last_check_out_at)}
                  className={UI.secondaryButton + " py-2 text-sm"}
                >
                  <LogOut className="h-4 w-4" aria-hidden />
                  {busy === "checkout" ? "Checking out…" : "Check out"}
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => void mutate()}
              disabled={isValidating}
              className={UI.secondaryButton + " py-2 text-sm"}
            >
              <RefreshCw className={`h-4 w-4 ${isValidating ? "animate-spin" : ""}`} aria-hidden />
              Refresh
            </button>
          </div>

          {feedback ? (
            <div
              role={feedback.tone === "error" ? "alert" : "status"}
              className={`mt-3 text-sm ${feedback.tone === "error" ? "text-[var(--ats-danger)]" : "text-[var(--ats-success)]"}`}
            >
              {feedback.text}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
