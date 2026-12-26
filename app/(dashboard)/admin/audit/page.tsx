"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  Download,
  RefreshCw,
  ScrollText,
  SlidersHorizontal,
  X,
} from "lucide-react";
import AccessGate from "@/components/AccessGate";
import EnterpriseTabs from "@/components/enterprise/EnterpriseTabs";
import StatusBadge from "@/components/enterprise/StatusBadge";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import { DatePicker } from "@/components/ui/DateTimeFields";

type AuditRow = {
  id: number;
  actor_user_id: number | null;
  actor_name?: string | null;
  actor_email?: string | null;
  action: string;
  metadata: Record<string, unknown>;
  created_at: string;
};

type SlaSettings = {
  stale_in_stage_days: number;
  interview_overdue_hours: number;
  updated_at: string | null;
  source: "database" | "default";
};

type OpsHealth = {
  database: { ok: boolean; latency_ms: number };
  redis: { configured: boolean; ok: boolean | null };
  queues: Record<string, number> | null;
  email_delivery_24h: { sent_24h: number; failed_24h: number } | null;
  cron_jobs: Array<{
    job_name: string;
    last_status: string;
    last_started_at: string;
    last_duration_ms: number | null;
    last_error: string | null;
    runs_24h: number;
    failures_24h: number;
  }>;
  expected_cron_jobs: Array<{ job_name: string; schedule: string; trigger: string }>;
  checked_at: string;
};

export default function AdminAuditPage() {
  const [tab, setTab] = useState("audit");

  // Audit Events state
  const [events, setEvents] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [actionFilter, setActionFilter] = useState("");
  const [queryText, setQueryText] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<AuditRow | null>(null);

  // SLA state
  const [sla, setSla] = useState<SlaSettings | null>(null);
  const [staleDays, setStaleDays] = useState("7");
  const [overdueHours, setOverdueHours] = useState("2");
  const [slaSaving, setSlaSaving] = useState(false);
  const [slaMessage, setSlaMessage] = useState<string | null>(null);

  // Ops health state
  const [ops, setOps] = useState<OpsHealth | null>(null);
  const [opsLoading, setOpsLoading] = useState(false);

  const loadEvents = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          limit: "50",
        });
        if (actionFilter.trim()) params.set("action", actionFilter.trim());
        if (queryText.trim()) params.set("q", queryText.trim());
        if (fromDate) params.set("from", fromDate);
        if (toDate) params.set("to", toDate);
        const data = await apiFetchJson<{
          events: AuditRow[];
          total: number;
          page: number;
          total_pages: number;
        }>(`/api/admin/audit-events?${params.toString()}`);
        setEvents(data.events || []);
        setTotal(Number(data.total || 0));
        setPage(Number(data.page || targetPage));
        setTotalPages(Number(data.total_pages || 1));
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "Failed to load audit events.");
      } finally {
        setLoading(false);
      }
    },
    [actionFilter, fromDate, page, queryText, toDate],
  );

  const loadSla = useCallback(async () => {
    try {
      const data = await apiFetchJson<{ settings: SlaSettings }>("/api/admin/sla-settings");
      setSla(data.settings);
      setStaleDays(String(data.settings.stale_in_stage_days));
      setOverdueHours(String(data.settings.interview_overdue_hours));
    } catch (e: unknown) {
      setSlaMessage(e instanceof Error ? e.message : "Failed to load SLA settings.");
    }
  }, []);

  const loadOps = useCallback(async () => {
    setOpsLoading(true);
    try {
      const data = await apiFetchJson<OpsHealth>("/api/admin/ops-health");
      setOps(data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load ops health.");
    } finally {
      setOpsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEvents(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab === "sla" && !sla) void loadSla();
    if (tab === "ops" && !ops) void loadOps();
  }, [tab, sla, ops, loadSla, loadOps]);

  function exportHref(format: "csv" | "json") {
    const params = new URLSearchParams({ format });
    if (actionFilter.trim()) params.set("action", actionFilter.trim());
    if (queryText.trim()) params.set("q", queryText.trim());
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    return `/api/admin/audit-events?${params.toString()}`;
  }

  async function saveSla(e: React.FormEvent) {
    e.preventDefault();
    setSlaSaving(true);
    setSlaMessage(null);
    try {
      const res = await apiFetchJson<{ settings: SlaSettings }>("/api/admin/sla-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stale_in_stage_days: Number(staleDays),
          interview_overdue_hours: Number(overdueHours),
        }),
      });
      setSla(res.settings);
      setSlaMessage("SLA thresholds saved.");
    } catch (err: unknown) {
      setSlaMessage(err instanceof Error ? err.message : "Could not save SLA thresholds.");
    } finally {
      setSlaSaving(false);
    }
  }

  return (
    <AccessGate permissionKey="access_control.manage">
      <div className={["space-y-4", UI.pageShell].join(" ")}>
        <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="inline-flex items-center gap-2 text-2xl font-semibold text-slate-900">
                <ScrollText className="h-5 w-5 text-blue-600" />
                Audit Explorer, SLA Rules & Ops Health
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Filter security/RBAC events, configure dashboard SLA thresholds, and monitor database, queues, and cron heartbeats.
              </p>
            </div>
            <Link href="/admin/permissions" className={UI.secondaryButton + " py-1.5 text-xs"}>
              ← Access control
            </Link>
          </div>
          <div className="mt-4">
            <EnterpriseTabs
              tabs={[
                { id: "audit", label: "Audit Log Explorer" },
                { id: "sla", label: "SLA Rules" },
                { id: "ops", label: "Ops & Cron Health" },
              ]}
              active={tab}
              onChange={setTab}
            />
          </div>
        </div>

        {error ? (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        ) : null}

        {tab === "audit" ? (
          <div className="space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadEvents(1);
              }}
              className="grid gap-3 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm md:grid-cols-5"
            >
              <input
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                placeholder="Action prefix (e.g. hrms., auth.)"
                className={UI.input}
              />
              <input
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="Search actor, email, or JSON"
                className={UI.input}
              />
              <DatePicker
                value={fromDate}
                onChange={setFromDate}
                max={toDate || undefined}
                placeholder="From date"
                aria-label="From date"
              />
              <DatePicker
                value={toDate}
                onChange={setToDate}
                min={fromDate || undefined}
                placeholder="To date"
                aria-label="To date"
              />
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={UI.primaryButton + " py-2 text-xs"}>
                  Filter
                </button>
                <a href={exportHref("csv")} className={UI.secondaryButton + " inline-flex items-center gap-1 py-2 text-xs"}>
                  <Download className="h-3.5 w-3.5" /> CSV
                </a>
                <a href={exportHref("json")} className={UI.secondaryButton + " inline-flex items-center gap-1 py-2 text-xs"}>
                  <Download className="h-3.5 w-3.5" /> JSON
                </a>
              </div>
            </form>

            {loading ? (
              <div className="rounded-2xl border border-gray-200 bg-white p-6 text-sm text-slate-600">
                Loading audit events…
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm">
                <table className="min-w-[780px] w-full text-sm lg:min-w-full">
                  <thead className="bg-slate-50">
                    <tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-slate-500">
                      <th className="px-4 py-3">When</th>
                      <th className="px-4 py-3">Action</th>
                      <th className="px-4 py-3">Actor</th>
                      <th className="px-4 py-3">Metadata</th>
                      <th className="px-4 py-3 text-right">Inspect</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((ev) => (
                      <tr key={ev.id} className="border-b border-slate-100 hover:bg-slate-50/70">
                        <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-600">
                          {new Date(ev.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                        </td>
                        <td className="px-4 py-2 font-mono text-xs text-slate-900">{ev.action}</td>
                        <td className="px-4 py-2 text-xs">
                          <div className="font-medium text-slate-800">
                            {ev.actor_name || (ev.actor_user_id ? `User #${ev.actor_user_id}` : "System")}
                          </div>
                          {ev.actor_email ? <div className="text-slate-400">{ev.actor_email}</div> : null}
                        </td>
                        <td className="max-w-md truncate px-4 py-2 font-mono text-[11px] text-slate-600">
                          {JSON.stringify(ev.metadata)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedEvent(ev)}
                            className="text-xs font-medium text-indigo-600 hover:underline"
                          >
                            Diff / JSON
                          </button>
                        </td>
                      </tr>
                    ))}
                    {events.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-500">
                          No audit events matched the selected filters.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
                <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-600">
                  <span>
                    Page {page} of {totalPages} · {total} events
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => void loadEvents(page - 1)}
                      className={UI.secondaryButton + " py-1 text-xs disabled:opacity-40"}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={page >= totalPages}
                      onClick={() => void loadEvents(page + 1)}
                      className={UI.secondaryButton + " py-1 text-xs disabled:opacity-40"}
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : null}

        {tab === "sla" ? (
          <form onSubmit={saveSla} className="max-w-xl space-y-4 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
            <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <SlidersHorizontal className="h-4 w-4 text-indigo-600" />
              Pipeline & Interview SLA thresholds
            </div>
            <p className="text-xs text-slate-500">
              Used live by the Dashboard SLA summary (`GET /api/dashboard/sla`).
              {sla?.source === "default" ? " Currently using default baseline values." : ""}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={UI.label}>Stale in stage (days)</label>
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={staleDays}
                  onChange={(e) => setStaleDays(e.target.value)}
                  className={UI.input}
                />
              </div>
              <div>
                <label className={UI.label}>Interview overdue (hours)</label>
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={overdueHours}
                  onChange={(e) => setOverdueHours(e.target.value)}
                  className={UI.input}
                />
              </div>
            </div>
            {slaMessage ? <div className="text-xs font-medium text-indigo-700">{slaMessage}</div> : null}
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-400">
                {sla?.updated_at ? `Updated ${new Date(sla.updated_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` : "Not yet saved"}
              </span>
              <button type="submit" disabled={slaSaving} className={UI.primaryButton + " py-2 text-xs"}>
                {slaSaving ? "Saving…" : "Save SLA rules"}
              </button>
            </div>
          </form>
        ) : null}

        {tab === "ops" ? (
          <div className="space-y-4">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void loadOps()}
                disabled={opsLoading}
                className={UI.secondaryButton + " inline-flex items-center gap-1.5 py-1.5 text-xs"}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${opsLoading ? "animate-spin" : ""}`} />
                Refresh health
              </button>
            </div>
            {ops ? (
              <>
                <div className="grid gap-3 md:grid-cols-3">
                  <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Database</div>
                    <div className="mt-2 flex items-center justify-between">
                      <StatusBadge status={ops.database.ok ? "healthy" : "down"} />
                      <span className="text-xs text-slate-500">{ops.database.latency_ms} ms</span>
                    </div>
                  </div>
                  <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Redis / Queue</div>
                    <div className="mt-2 flex items-center justify-between">
                      <StatusBadge
                        status={!ops.redis.configured ? "unconfigured" : ops.redis.ok ? "healthy" : "unavailable"}
                      />
                      {ops.queues ? (
                        <span className="text-xs text-slate-500">
                          {ops.queues.waiting ?? 0} wait · {ops.queues.failed ?? 0} fail
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Email (24h)</div>
                    <div className="mt-2 text-sm font-semibold text-slate-900">
                      {ops.email_delivery_24h
                        ? `${ops.email_delivery_24h.sent_24h} sent · ${ops.email_delivery_24h.failed_24h} failed`
                        : "Unavailable"}
                    </div>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm">
                  <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-3 text-sm font-semibold text-slate-900">
                    <Activity className="h-4 w-4 text-indigo-600" />
                    Scheduled jobs & cron heartbeats
                  </div>
                  <table className="min-w-[700px] w-full text-sm">
                    <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Job</th>
                        <th className="px-4 py-2.5">Schedule / Trigger</th>
                        <th className="px-4 py-2.5">Last status</th>
                        <th className="px-4 py-2.5">Last run</th>
                        <th className="px-4 py-2.5">24h runs / fails</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ops.expected_cron_jobs.map((expected) => {
                        const hb = ops.cron_jobs.find((c) => c.job_name === expected.job_name);
                        return (
                          <tr key={expected.job_name} className="border-t border-slate-100">
                            <td className="px-4 py-2.5 font-mono text-xs font-medium">{expected.job_name}</td>
                            <td className="px-4 py-2.5 text-xs text-slate-600">
                              <div>{expected.schedule}</div>
                              <div className="font-mono text-[11px] text-slate-400">{expected.trigger}</div>
                            </td>
                            <td className="px-4 py-2.5">
                              <StatusBadge status={hb ? hb.last_status : "no heartbeat"} />
                            </td>
                            <td className="px-4 py-2.5 text-xs text-slate-600">
                              {hb
                                ? `${new Date(hb.last_started_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}${hb.last_duration_ms != null ? ` (${hb.last_duration_ms}ms)` : ""}`
                                : "Never recorded"}
                              {hb?.last_error ? (
                                <div className="mt-0.5 text-[11px] text-rose-600">{hb.last_error}</div>
                              ) : null}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-slate-600">
                              {hb ? `${hb.runs_24h} / ${hb.failures_24h}` : "0 / 0"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="rounded-2xl border border-gray-200 bg-white p-6 text-sm text-slate-500">
                Loading operational health…
              </div>
            )}
          </div>
        ) : null}

        {selectedEvent ? (
          <div
            className="fixed inset-0 z-[var(--ats-layer-dialog,120)] flex justify-end bg-slate-950/50 backdrop-blur-xs"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setSelectedEvent(null);
            }}
          >
            <div className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl dark:border-l dark:border-slate-700 dark:bg-slate-900">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
                <div>
                  <div className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">{selectedEvent.action}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Event #{selectedEvent.id} ·{" "}
                    {new Date(selectedEvent.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedEvent(null)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
                  aria-label="Close detail drawer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="font-semibold text-slate-700">Actor</div>
                  <div className="mt-1 text-slate-900">
                    {selectedEvent.actor_name || "System"}{" "}
                    {selectedEvent.actor_email ? `(${selectedEvent.actor_email})` : ""}
                    {selectedEvent.actor_user_id ? ` · ID #${selectedEvent.actor_user_id}` : ""}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 font-semibold text-slate-700">Structured Metadata (JSON)</div>
                  <pre className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-950 p-4 text-[11px] leading-relaxed text-emerald-200">
                    {JSON.stringify(selectedEvent.metadata ?? {}, null, 2)}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </AccessGate>
  );
}
