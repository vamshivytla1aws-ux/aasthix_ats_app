"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import useSWR from "swr";
import { CheckSquare, Plus, RefreshCw, Search, X } from "lucide-react";
import { useListSearchParam } from "@/lib/useListSearchParam";
import AssignApplicationForm from "@/components/AssignApplicationForm";
import PipelineBoard from "@/components/PipelineBoard";
import {
  KANBAN_ORDER,
  STAGES,
  type ApplicationRow,
  type PipelineSort,
  type PipelineView,
  type Stage,
} from "@/components/pipeline/types";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import AccessGate from "@/components/AccessGate";
import ContextualCopilotPanel from "@/components/enterprise/ContextualCopilotPanel";
import OperationResultBanner from "@/components/enterprise/OperationResultBanner";
import ViewportPortal from "@/components/ui/ViewportPortal";

type Job = {
  id: number;
  title: string;
  company?: string | null;
};

type RecruiterOption = { id: number; full_name: string; email?: string | null };

const SORT_OPTIONS: Array<{ value: PipelineSort; label: string }> = [
  { value: "recent", label: "Most recent" },
  { value: "stale", label: "Most stale" },
  { value: "upcoming_interview", label: "Next interview" },
  { value: "name", label: "Name A–Z" },
];

function PipelinePageContent() {
  const searchParams = useSearchParams();
  const appFromUrl = useMemo(() => {
    const raw = searchParams.get("app") ?? searchParams.get("application");
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [searchParams]);

  const [error, setError] = useState<string | null>(null);
  const [focusAppId, setFocusAppId] = useState<number | null>(appFromUrl);

  useEffect(() => {
    if (appFromUrl) setFocusAppId(appFromUrl);
  }, [appFromUrl]);

  const [q, setQ] = useListSearchParam<string>("q", "");
  const [stage, setStage] = useListSearchParam<string>("stage", "", STAGES);
  const [jobId, setJobId] = useListSearchParam<string>("job_id", "");
  const [company, setCompany] = useListSearchParam<string>("company", "");
  const [aging, setAging] = useListSearchParam<string>("aging", "", ["1"]);
  const [assignedTo, setAssignedTo] = useListSearchParam<string>("assigned_to", "");
  const [sort, setSort] = useListSearchParam<PipelineSort>("sort", "recent", [
    "recent",
    "stale",
    "upcoming_interview",
    "name",
  ]);
  const [view, setView] = useListSearchParam<PipelineView>("view", "kanban", ["kanban", "table"]);
  const [showRejected, setShowRejected] = useState(false);

  const [bulkSelectMode, setBulkSelectMode] = useState(false);
  const [selectedAppIds, setSelectedAppIds] = useState<Set<number>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkToast, setBulkToast] = useState<string | null>(null);
  const [bulkToastTone, setBulkToastTone] = useState<"success" | "partial" | "blocked" | "error" | "info">("info");
  const [bulkStage, setBulkStage] = useState<Stage | "">("");
  const [bulkDispositionId, setBulkDispositionId] = useState<string>("");
  const [bulkAssignUserId, setBulkAssignUserId] = useState<string>("");
  const [bulkAssignMode, setBulkAssignMode] = useState<"idle" | "owner" | "stage">("idle");

  const [debouncedQ, setDebouncedQ] = useState(q);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable)) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keep stage filtering client-side so live counts on all pills and Show Rejected (N) stay accurate.
  const applicationsKey = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedQ.trim().length > 0) params.set("q", debouncedQ.trim());
    if (jobId) params.set("job_id", jobId);
    if (company) params.set("company", company);
    if (aging) params.set("aging", aging);
    if (assignedTo) params.set("assigned_to", assignedTo);
    if (sort && sort !== "recent") params.set("sort", sort);
    const qs = params.toString();
    return `/api/applications${qs ? `?${qs}` : ""}`;
  }, [debouncedQ, jobId, company, assignedTo, aging, sort]);

  const {
    data: applications = [],
    error: swrError,
    isLoading,
    isValidating,
    mutate: mutateApplications,
  } = useSWR<ApplicationRow[]>(applicationsKey, dashboardFetcher, {
    refreshInterval: 60_000,
    onError: (err) => setError((err as Error)?.message || "Something went wrong"),
    onSuccess: () => setError(null),
  });

  const { data: jobs = [], mutate: mutateJobs } = useSWR<Job[]>("/api/jobs", dashboardFetcher, {
    refreshInterval: 60_000,
  });

  const { data: meData, error: meError } = useSWR<{
    user?: { id?: number; role?: string };
    permissions?: Record<string, boolean>;
  }>("/api/auth/me", dashboardFetcher, {
    refreshInterval: 120_000,
  });
  const currentUserId = meData?.user?.id != null ? Number(meData.user.id) : undefined;
  const canManage = useMemo(() => {
    if (meError || !meData) return false;
    const role = (meData.user?.role || "user").toLowerCase();
    return role === "admin" || role === "workspace_owner" || meData.permissions?.["pipeline.manage"] === true;
  }, [meData, meError]);

  const { data: recruiters = [] } = useSWR<RecruiterOption[]>(
    canManage ? "/api/pipeline/recruiters" : null,
    dashboardFetcher,
    { refreshInterval: 120_000 }
  );

  const { data: rejectReasonData } = useSWR<{ reasons: { id: number; label: string }[] }>(
    bulkStage === "Rejected" ? "/api/disposition-reasons?category=reject" : null,
    dashboardFetcher
  );
  const rejectReasonRows = rejectReasonData?.reasons ?? [];

  const numericJobId = useMemo(() => {
    const n = Number(jobId);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [jobId]);

  const { data: activeJob } = useSWR<{ pipeline_wip_limits?: Record<string, number> | null }>(
    numericJobId ? `/api/jobs/${numericJobId}` : null,
    dashboardFetcher,
    { refreshInterval: 120_000 }
  );

  // Opt-in WIP warnings only when explicitly configured on a filtered job.
  const wipLimitsOverride = useMemo(() => {
    const raw = activeJob?.pipeline_wip_limits;
    if (!raw || typeof raw !== "object") return undefined;
    const out: Partial<Record<Stage, number>> = {};
    for (const s of STAGES) {
      const v = raw[s];
      if (typeof v === "number" && Number.isFinite(v) && v >= 1) out[s] = Math.trunc(v);
    }
    return Object.keys(out).length ? out : undefined;
  }, [activeJob?.pipeline_wip_limits]);

  const loading = isLoading && applications.length === 0;

  const stageCounts = useMemo(() => {
    const counts: Record<Stage, number> = {
      Applied: 0,
      Screening: 0,
      "Screening Failed": 0,
      Interview: 0,
      Selected: 0,
      Rejected: 0,
    };
    for (const a of applications) {
      if (a.stage in counts) counts[a.stage] += 1;
    }
    return counts;
  }, [applications]);

  const rejectedCount = stageCounts.Rejected;
  const activeCount = Math.max(0, applications.length - rejectedCount);
  const showRejectedEffective = showRejected || stage === "Rejected";

  const companyOptions = useMemo(() => {
    const seen = new Set<string>();
    const values: string[] = [];
    for (const job of jobs) {
      const value = String(job.company ?? "").trim();
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(value);
    }
    return values.sort((a, b) => a.localeCompare(b));
  }, [jobs]);

  const ownerFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of recruiters) {
      map.set(String(r.id), r.full_name);
    }
    for (const a of applications) {
      if (a.assigned_recruiter_user_id != null && a.assigned_recruiter_name) {
        const key = String(a.assigned_recruiter_user_id);
        if (!map.has(key)) map.set(key, a.assigned_recruiter_name);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [applications, recruiters]);

  const toggleAppSelect = useCallback(
    (id: number) => {
      const target = applications.find((a) => a.id === id);
      if (target && target.can_edit === false) return;
      setSelectedAppIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [applications]
  );

  const toggleSelectAllVisible = useCallback((ids: number[], selectAll: boolean) => {
    setSelectedAppIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (selectAll) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  function handleStageUpdated(updated: ApplicationRow) {
    void mutateApplications(
      (prev) => (prev ?? []).map((a) => (a.id === updated.id ? { ...a, ...updated } : a)),
      { revalidate: false }
    );
  }

  async function runBulkAssign() {
    const uid = bulkAssignUserId === "" ? null : Number(bulkAssignUserId);
    if (bulkAssignUserId !== "" && (!Number.isFinite(uid) || (uid as number) <= 0)) {
      setBulkToast("Pick a valid owner or leave empty to clear.");
      setBulkToastTone("blocked");
      return;
    }
    setBulkBusy(true);
    setBulkToast(null);
    try {
      await apiFetchJson("/api/applications/bulk-assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          application_ids: Array.from(selectedAppIds),
          assigned_recruiter_user_id: uid,
        }),
      });
      setBulkToast(`Updated owner on ${selectedAppIds.size} card(s).`);
      setBulkToastTone("success");
      setSelectedAppIds(new Set());
      setBulkAssignMode("idle");
      void mutateApplications();
    } catch (e: any) {
      const msg = e instanceof ApiError && e.status === 403 ? `${e.message} — pipeline.manage required.` : e?.message || "Failed";
      setBulkToast(msg);
      setBulkToastTone(e instanceof ApiError && e.status === 403 ? "blocked" : "error");
    } finally {
      setBulkBusy(false);
    }
  }

  async function runBulkStage() {
    if (!bulkStage) {
      setBulkToast("Choose a target stage.");
      setBulkToastTone("blocked");
      return;
    }
    setBulkBusy(true);
    setBulkToast(null);
    try {
      const result = await apiFetchJson<{ updated: number; errors: Array<{ id: number; error: string }> }>(
        "/api/applications/bulk-stage",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            application_ids: Array.from(selectedAppIds),
            stage: bulkStage,
            disposition_reason_id: bulkStage === "Rejected" ? Number(bulkDispositionId) : undefined,
          }),
        }
      );
      const failures = result.errors ?? [];
      setBulkToast(
        failures.length
          ? `Moved ${result.updated}. ${failures.map((item) => `#${item.id}: ${item.error}`).join(" / ")}`
          : `Moved ${result.updated} application(s) to ${bulkStage}.`
      );
      setBulkToastTone(failures.length ? (result.updated ? "partial" : "blocked") : "success");
      setSelectedAppIds(new Set(failures.map((item) => item.id)));
      if (!failures.length) {
        setBulkStage("");
        setBulkDispositionId("");
        setBulkAssignMode("idle");
      }
      void mutateApplications();
    } catch (e: any) {
      setBulkToast(e?.message || "Bulk stage failed");
      setBulkToastTone("error");
    } finally {
      setBulkBusy(false);
    }
  }

  const hasActiveFilters = Boolean(q || stage || jobId || company || aging || assignedTo || sort !== "recent");

  return (
    <AccessGate permissionKey="pipeline.view">
      <div className="mx-auto w-full max-w-[1680px] space-y-4 px-4 py-5 sm:px-6">
        {/* Clean compact header */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Pipeline</h1>
            <p className="mt-0.5 text-sm text-slate-500">
              {swrError ? (
                <span className="text-rose-600">{(swrError as Error).message}</span>
              ) : loading ? (
                "Loading applications…"
              ) : showRejectedEffective ? (
                `${applications.length} total applications`
              ) : (
                `${activeCount} active applications`
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {canManage ? (
              <button
                type="button"
                onClick={() => setAddModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[#0d5f59]"
              >
                <Plus className="h-4 w-4" aria-hidden />
                Add candidate
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                void mutateApplications();
                void mutateJobs();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isValidating ? "animate-spin" : ""}`} aria-hidden />
              Refresh
            </button>
          </div>
        </header>

        {!canManage ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
            <strong className="font-semibold">View-only mode.</strong> Drag/drop and stage updates require{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5 text-xs">pipeline.manage</code>.
          </div>
        ) : null}

        {appFromUrl ? (
          <ContextualCopilotPanel scope="application" entityId={appFromUrl} subtitle={`Application #${appFromUrl}`} />
        ) : null}

        {/* Single sticky toolbar */}
        <div className="sticky top-[4.25rem] z-30 rounded-2xl border border-slate-200/90 bg-white/95 p-3 shadow-sm backdrop-blur">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[210px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                ref={searchInputRef}
                className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20"
                placeholder="Search name, email, phone, job…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>

            <select
              className="max-w-[200px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0f766e]"
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
              aria-label="Filter by job"
            >
              <option value="">All jobs</option>
              {jobs.map((j) => (
                <option key={j.id} value={String(j.id)}>
                  {j.title}
                  {j.company ? ` — ${j.company}` : ""}
                </option>
              ))}
            </select>

            <select
              className="max-w-[175px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0f766e]"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              aria-label="Filter by company"
            >
              <option value="">All companies</option>
              {companyOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0f766e]"
              value={assignedTo}
              onChange={(e) => setAssignedTo(e.target.value)}
              aria-label="Filter by owner"
            >
              <option value="">Owner: All</option>
              <option value="me">Owner: My queue</option>
              <option value="unassigned">Owner: Unassigned</option>
              {ownerFilterOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setAging(aging === "1" ? "" : "1")}
              className={[
                "inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-sm font-medium transition",
                aging === "1"
                  ? "border-amber-300 bg-amber-50 text-amber-900"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
              ].join(" ")}
            >
              Stale &gt;7d
              {aging === "1" ? <X className="h-3.5 w-3.5" aria-hidden /> : null}
            </button>

            <select
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0f766e]"
              value={sort}
              onChange={(e) => setSort(e.target.value as PipelineSort)}
              aria-label="Sort applications"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  Sort: {opt.label}
                </option>
              ))}
            </select>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
              <button
                type="button"
                role="switch"
                aria-checked={showRejectedEffective}
                onClick={() => {
                  const next = !showRejectedEffective;
                  setShowRejected(next);
                  if (!next && stage === "Rejected") setStage("");
                }}
                className={[
                  "relative inline-flex h-5 w-9 shrink-0 rounded-full transition",
                  showRejectedEffective ? "bg-[#0f766e]" : "bg-slate-200",
                ].join(" ")}
              >
                <span
                  className={[
                    "inline-block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow transition",
                    showRejectedEffective ? "translate-x-4" : "translate-x-0.5",
                  ].join(" ")}
                />
              </button>
              <span className="whitespace-nowrap font-medium">
                Show Rejected <span className="tabular-nums text-slate-500">({rejectedCount})</span>
              </span>
            </label>

            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => setView("kanban")}
                className={[
                  "rounded-lg px-3 py-1.5 text-sm font-semibold transition",
                  view === "kanban" ? "bg-[#0f766e] text-white shadow-sm" : "text-slate-600 hover:text-slate-900",
                ].join(" ")}
              >
                Kanban
              </button>
              <button
                type="button"
                onClick={() => setView("table")}
                className={[
                  "rounded-lg px-3 py-1.5 text-sm font-semibold transition",
                  view === "table" ? "bg-[#0f766e] text-white shadow-sm" : "text-slate-600 hover:text-slate-900",
                ].join(" ")}
              >
                Table
              </button>
            </div>

            {canManage ? (
              <button
                type="button"
                onClick={() => {
                  setBulkSelectMode((v) => !v);
                  setSelectedAppIds(new Set());
                  setBulkAssignMode("idle");
                }}
                className={[
                  "inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold transition",
                  bulkSelectMode
                    ? "border-[#0f766e] bg-teal-50 text-[#0f766e]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
                ].join(" ")}
              >
                <CheckSquare className="h-3.5 w-3.5" aria-hidden />
                {bulkSelectMode ? "Done" : "Bulk"}
              </button>
            ) : null}

            {hasActiveFilters ? (
              <button
                type="button"
                onClick={() => {
                  setQ("");
                  setStage("");
                  setJobId("");
                  setCompany("");
                  setAging("");
                  setAssignedTo("");
                  setSort("recent");
                }}
                className="rounded-xl px-2.5 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Reset
              </button>
            ) : null}
          </div>
        </div>

        {/* Stage filter pills with live counts */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setStage("")}
            className={[
              "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition",
              stage === ""
                ? "border-[#0f766e] bg-[#0f766e] text-white"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
            ].join(" ")}
          >
            All
            <span
              className={[
                "rounded-full px-1.5 py-0.5 text-[10px] tabular-nums",
                stage === "" ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600",
              ].join(" ")}
            >
              {showRejectedEffective ? applications.length : activeCount}
            </span>
          </button>

          {KANBAN_ORDER.map((s) => {
            if (s === "Screening Failed" && stageCounts[s] === 0 && stage !== s) return null;
            const active = stage === s;
            return (
              <button
                key={s}
                type="button"
                onClick={() => {
                  if (active) {
                    setStage("");
                  } else {
                    setStage(s);
                    if (s === "Rejected") setShowRejected(true);
                  }
                }}
                className={[
                  "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                  active
                    ? "border-[#0f766e] bg-teal-50 text-[#0f766e]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
                ].join(" ")}
              >
                {s}
                <span
                  className={[
                    "rounded-full px-1.5 py-0.5 text-[10px] tabular-nums",
                    active ? "bg-teal-100 text-[#0f766e]" : "bg-slate-100 text-slate-600",
                  ].join(" ")}
                >
                  {stageCounts[s]}
                </span>
              </button>
            );
          })}
        </div>

        {bulkToast ? (
          <OperationResultBanner
            tone={bulkToastTone}
            message={bulkToast}
            hint={
              bulkToastTone === "blocked"
                ? "Fix the required input or permissions and retry."
                : null
            }
          />
        ) : null}

        {(error || swrError) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
            <span>{(error || (swrError as Error)?.message || "Request failed") as string}</span>
            <button
              type="button"
              className="rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              onClick={() => void mutateApplications()}
            >
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="flex gap-3 overflow-x-auto pb-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="min-w-[285px] flex-1 basis-[290px] rounded-2xl border border-slate-200 bg-slate-50/70 p-3"
              >
                <div className="h-6 w-28 animate-pulse rounded bg-slate-200" />
                <div className="mt-3 space-y-2">
                  {Array.from({ length: 3 }).map((__, j) => (
                    <div key={j} className="rounded-xl border border-slate-200 bg-white p-3">
                      <div className="h-3.5 w-32 animate-pulse rounded bg-slate-200" />
                      <div className="mt-2 h-3 w-24 animate-pulse rounded bg-slate-100" />
                      <div className="mt-3 h-5 w-20 animate-pulse rounded bg-slate-100" />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : applications.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
            <div className="text-base font-bold text-slate-900">No applications found</div>
            <p className="mt-1 text-sm text-slate-500">
              {hasActiveFilters
                ? "Try clearing your search or filters to see more applications."
                : "Add your first candidate to start tracking them across stages."}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              {canManage ? (
                <button
                  type="button"
                  onClick={() => setAddModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0d5f59]"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  Add candidate
                </button>
              ) : null}
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={() => {
                    setQ("");
                    setStage("");
                    setJobId("");
                    setCompany("");
                    setAging("");
                    setAssignedTo("");
                    setSort("recent");
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <PipelineBoard
            applications={applications}
            onStageUpdated={handleStageUpdated}
            onRefreshRequested={() => void mutateApplications()}
            onApplicationRemoved={() => void mutateApplications()}
            canManage={canManage}
            recruiters={recruiters}
            currentUserId={currentUserId}
            bulkSelectMode={bulkSelectMode}
            selectedApplicationIds={selectedAppIds}
            onToggleApplicationSelected={toggleAppSelect}
            onToggleSelectAllVisible={toggleSelectAllVisible}
            wipLimitsOverride={wipLimitsOverride}
            staleDaysThreshold={7}
            isRefreshing={Boolean(isValidating && applications.length > 0)}
            view={view}
            activeStage={stage as Stage | ""}
            showRejected={showRejectedEffective}
            sort={sort}
            onOpenAddCandidate={() => setAddModalOpen(true)}
            focusApplicationId={focusAppId}
            onFocusHandled={() => setFocusAppId(null)}
          />
        )}

        {/* Floating sticky bottom bulk bar */}
        {selectedAppIds.size > 0 && canManage ? (
          <div className="fixed inset-x-0 bottom-5 z-40 flex justify-center px-4 pointer-events-none">
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-[#0d3b38] px-4 py-2.5 text-sm text-white shadow-2xl">
              <span className="border-r border-white/20 pr-3 font-semibold tabular-nums">
                {selectedAppIds.size} selected
              </span>

              {bulkAssignMode === "owner" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className="rounded-lg border border-white/20 bg-white/10 px-2.5 py-1 text-xs text-white outline-none"
                    value={bulkAssignUserId}
                    onChange={(e) => setBulkAssignUserId(e.target.value)}
                  >
                    <option value="" className="text-slate-900">Clear owner</option>
                    {recruiters.map((r) => (
                      <option key={r.id} value={String(r.id)} className="text-slate-900">
                        {r.full_name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void runBulkAssign()}
                    className="rounded-lg bg-[#0f766e] px-3 py-1 text-xs font-semibold text-white hover:bg-[#149188] disabled:opacity-50"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkAssignMode("idle")}
                    className="px-2 py-1 text-xs text-white/75 hover:text-white"
                  >
                    Back
                  </button>
                </div>
              ) : bulkAssignMode === "stage" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className="rounded-lg border border-white/20 bg-white/10 px-2.5 py-1 text-xs text-white outline-none"
                    value={bulkStage}
                    onChange={(e) => setBulkStage((e.target.value || "") as Stage | "")}
                  >
                    <option value="" className="text-slate-900">Stage…</option>
                    {STAGES.map((s) => (
                      <option key={s} value={s} className="text-slate-900">
                        {s}
                      </option>
                    ))}
                  </select>
                  {bulkStage === "Rejected" ? (
                    <select
                      className="rounded-lg border border-white/20 bg-white/10 px-2.5 py-1 text-xs text-white outline-none"
                      value={bulkDispositionId}
                      onChange={(e) => setBulkDispositionId(e.target.value)}
                    >
                      <option value="" className="text-slate-900">Reason…</option>
                      {rejectReasonRows.map((r) => (
                        <option key={r.id} value={String(r.id)} className="text-slate-900">
                          {r.label}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <button
                    type="button"
                    disabled={bulkBusy || !bulkStage}
                    onClick={() => void runBulkStage()}
                    className="rounded-lg bg-[#0f766e] px-3 py-1 text-xs font-semibold text-white hover:bg-[#149188] disabled:opacity-50"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkAssignMode("idle")}
                    className="px-2 py-1 text-xs text-white/75 hover:text-white"
                  >
                    Back
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setBulkAssignMode("owner")}
                    className="rounded-lg border border-white/25 bg-white/10 px-3 py-1 text-xs font-semibold hover:bg-white/20"
                  >
                    Assign owner
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkAssignMode("stage")}
                    className="rounded-lg border border-white/25 bg-white/10 px-3 py-1 text-xs font-semibold hover:bg-white/20"
                  >
                    Move stage
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setSelectedAppIds(new Set());
                  setBulkAssignMode("idle");
                }}
                className="pl-2 text-xs font-semibold text-white/80 hover:text-white"
              >
                Clear
              </button>
            </div>
          </div>
        ) : null}

        {/* Compact + Add candidate modal */}
        {addModalOpen ? (
          <ViewportPortal onClose={() => setAddModalOpen(false)}>
            <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4">
              <button
                type="button"
                className="absolute inset-0 bg-black/40"
                aria-label="Close"
                data-viewport-close
              />
              <div className="relative z-10 w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
                <div className="mb-4 flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Add candidate to pipeline</h2>
                    <p className="mt-0.5 text-sm text-slate-500">
                      Link an existing candidate to a job opening. Duplicates are blocked safely.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-viewport-close
                    className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
                    aria-label="Close"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <AssignApplicationForm
                  embedded
                  onAssigned={() => {
                    void mutateApplications();
                    setAddModalOpen(false);
                  }}
                />
              </div>
            </div>
          </ViewportPortal>
        ) : null}
      </div>
    </AccessGate>
  );
}

export default function PipelinePage() {
  return (
    <Suspense
      fallback={
        <AccessGate permissionKey="pipeline.view">
          <div className="p-6 text-sm text-slate-500">Loading pipeline…</div>
        </AccessGate>
      }
    >
      <PipelinePageContent />
    </Suspense>
  );
}
