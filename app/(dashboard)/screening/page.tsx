"use client";

import React, { useEffect, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import { BarChart3, Clock, RefreshCw, Send, TrendingUp } from "lucide-react";
import AccessGate from "@/components/AccessGate";
import Toast from "@/components/Toast";
import { apiFetchJson } from "@/lib/apiClient";
import { SCREENING_PASS_THRESHOLD } from "@/lib/screeningDecision";
import { formatInAtsTimezone } from "@/lib/timezones";
import { UI } from "@/lib/ui";
import { useAuthSession } from "@/lib/useAuthSession";

type Analytics = {
  summary: {
    pending: number;
    expired: number;
    submitted: number;
    pending_manual_review?: number;
    total_tests: number;
    pass_rate_percent: number | null;
    avg_score_submitted: number | null;
    avg_seconds_to_submit: number | null;
    resend_count: number;
  };
  by_job: Array<{
    job_id: number;
    job_title: string;
    tests_count: number;
    submitted: number;
    passed: number;
    pass_rate_percent: number | null;
    avg_score: number | null;
  }>;
  pending_queue: Array<{
    test_id: number;
    application_id: number;
    candidate_id?: number;
    candidate_name: string;
    job_title: string;
    expires_at: string;
  }>;
};

function formatDuration(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const m = Math.floor(seconds / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

export default function ScreeningAnalyticsPage() {
  const { data: session } = useAuthSession();
  const canManage = session?.permissions?.["pipeline.manage"] === true;

  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [resendingAppId, setResendingAppId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; variant: "success" | "error" } | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetchJson<Analytics>("/api/screening/analytics");
      setData(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load screening analytics");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleResend(applicationId: number, candidateName: string) {
    if (!canManage || resendingAppId !== null) return;
    if (!(await appConfirm(`Generate a fresh screening test link and email ${candidateName}? The previous link will expire.`, { confirmLabel: "Send link" }))) {
      return;
    }
    setResendingAppId(applicationId);
    try {
      const res = await apiFetchJson<{ emailSent?: boolean }>(
        `/api/screening-tests/by-application/${applicationId}/resend`,
        { method: "POST" },
      );
      setToast({
        message:
          res.emailSent === false
            ? `New link created for ${candidateName}, but email delivery failed.`
            : `Fresh screening test link sent to ${candidateName}.`,
        variant: res.emailSent === false ? "error" : "success",
      });
      await load();
    } catch (e: unknown) {
      setToast({
        message: e instanceof Error ? e.message : "Failed to resend screening test",
        variant: "error",
      });
    } finally {
      setResendingAppId(null);
    }
  }

  return (
    <AccessGate permissionKey="pipeline.view">
      {toast ? <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} autoHideMs={4000} /> : null}
      <div className={["space-y-6", UI.pageShell].join(" ")}>
        <div className="flex flex-col gap-4 rounded-2xl border border-[#e2e8f0] bg-white p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-[#0d3b38]">Screening analytics</h1>
            <p className="mt-1 text-sm text-slate-600">
              Pass rates, scores by job, pending queue (IST), resends, and time-to-submit.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            aria-busy={loading}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#e2e8f0] bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-[#f5f7f6] disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        {error ? (
          <div role="alert" aria-live="polite" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {error}
          </div>
        ) : null}

        {loading && !data ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" role="status" aria-label="Loading screening analytics">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-28 animate-pulse rounded-2xl bg-slate-200/70" />
            ))}
          </div>
        ) : data ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <TrendingUp className="h-4 w-4 text-[#0f766e]" />
                  Pass rate
                </div>
                <div className="mt-2 text-2xl font-bold text-[#0d3b38]">
                  {data.summary.pass_rate_percent == null ? "—" : `${data.summary.pass_rate_percent}%`}
                </div>
                <div className="text-xs text-slate-500">Scored tests ≥ {SCREENING_PASS_THRESHOLD}</div>
              </div>
              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <BarChart3 className="h-4 w-4 text-[#0f766e]" />
                  Avg score
                </div>
                <div className="mt-2 text-2xl font-bold text-[#0d3b38]">
                  {data.summary.avg_score_submitted ?? "—"}
                </div>
                <div className="text-xs text-slate-500">Among evaluated tests</div>
              </div>
              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <Clock className="h-4 w-4 text-[#0f766e]" />
                  Avg time to submit
                </div>
                <div className="mt-2 text-2xl font-bold text-[#0d3b38]">
                  {formatDuration(data.summary.avg_seconds_to_submit)}
                </div>
                <div className="text-xs text-slate-500">From invite to submit</div>
              </div>
              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Resends</div>
                <div className="mt-2 text-2xl font-bold text-[#0d3b38]">{data.summary.resend_count}</div>
                <div className="text-xs text-slate-500">Recruiter resent test links</div>
              </div>
            </div>

            {data.summary.pending_manual_review ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <strong>{data.summary.pending_manual_review}</strong> submitted test(s) need manual recruiter review because automated scoring was unavailable.
              </div>
            ) : null}

            <div className="grid gap-4 lg:grid-cols-3">
              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm lg:col-span-1">
                <div className="text-sm font-semibold text-[#0d3b38]">Queue</div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-amber-50 p-3">
                    <div className="text-xl font-bold text-amber-900">{data.summary.pending}</div>
                    <div className="text-[10px] font-semibold uppercase text-amber-800">Pending</div>
                  </div>
                  <div className="rounded-xl bg-[#f5f7f6] p-3">
                    <div className="text-xl font-bold text-slate-800">{data.summary.expired}</div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">Expired</div>
                  </div>
                  <div className="rounded-xl bg-emerald-50 p-3">
                    <div className="text-xl font-bold text-emerald-900">{data.summary.submitted}</div>
                    <div className="text-[10px] font-semibold uppercase text-emerald-800">Done</div>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm lg:col-span-2">
                <div className="text-sm font-semibold text-[#0d3b38]">By job</div>
                <div className="mt-3 max-h-64 overflow-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="sticky top-0 bg-white text-xs uppercase text-slate-500">
                      <tr>
                        <th scope="col" className="py-2 pr-2">Job</th>
                        <th scope="col" className="py-2 pr-2">Tests</th>
                        <th scope="col" className="py-2 pr-2">Pass %</th>
                        <th scope="col" className="py-2">Avg</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ats-border)]">
                      {data.by_job.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-4 text-slate-500">
                            No screening data yet.
                          </td>
                        </tr>
                      ) : (
                        data.by_job.map((j) => (
                          <tr key={j.job_id}>
                            <td className="py-2 pr-2 font-medium text-slate-900">
                              <Link href={`/jobs/${j.job_id}`} className="text-[#0f766e] hover:underline">
                                {j.job_title}
                              </Link>
                            </td>
                            <td className="py-2 pr-2 text-slate-600">{j.tests_count}</td>
                            <td className="py-2 pr-2 text-slate-600">
                              {j.pass_rate_percent == null ? "—" : `${j.pass_rate_percent}%`}
                            </td>
                            <td className="py-2 text-slate-600">{j.avg_score ?? "—"}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
              <div className="text-sm font-semibold text-[#0d3b38]">Pending tests (next to expire)</div>
              <div className="mt-3 max-h-80 overflow-auto">
                {data.pending_queue.length === 0 ? (
                  <p className="text-sm text-slate-500">No pending tests.</p>
                ) : (
                  <ul className="divide-y divide-[var(--ats-border)] text-sm">
                    {data.pending_queue.map((row) => (
                      <li key={row.test_id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <div className="min-w-0">
                          {row.candidate_id ? (
                            <Link
                              href={`/candidates/${row.candidate_id}?application=${row.application_id}`}
                              className="font-medium text-[#0f766e] hover:underline"
                            >
                              {row.candidate_name}
                            </Link>
                          ) : (
                            <span className="font-medium text-slate-900">{row.candidate_name}</span>
                          )}
                          <span className="ml-2 text-slate-500">· {row.job_title}</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-xs font-medium text-amber-700">
                            Expires {formatInAtsTimezone(row.expires_at)} IST
                          </span>
                          {canManage ? (
                            <button
                              type="button"
                              disabled={resendingAppId === row.application_id}
                              onClick={() => void handleResend(row.application_id, row.candidate_name)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1 text-xs font-semibold text-[#0f766e] transition hover:bg-teal-50 disabled:opacity-50"
                            >
                              <Send className="h-3 w-3" />
                              {resendingAppId === row.application_id ? "Sending…" : "Resend"}
                            </button>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </AccessGate>
  );
}
