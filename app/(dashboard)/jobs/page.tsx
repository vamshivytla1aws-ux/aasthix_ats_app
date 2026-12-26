"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appConfirm, appPrompt } from "@/components/ui/ConfirmProvider";
import useSWR from "swr";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Bookmark,
  ChevronDown,
  Download,
  FileText,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import AccessGate from "@/components/AccessGate";
import Toast, { type ToastTone } from "@/components/Toast";
import JobForm from "@/components/JobForm";
import JdTemplatesModal from "@/components/jobs/JdTemplatesModal";
import JdPreviewDrawer from "@/components/jobs/JdPreviewDrawer";
import SendJdModal from "@/components/jobs/SendJdModal";
import JobsTable from "@/components/jobs/JobsTable";
import JobsWorkflowView from "@/components/jobs/JobsWorkflowView";
import JobMatchHubModal from "@/components/JobMatchHubModal";
import DispositionReasonModal from "@/components/DispositionReasonModal";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { csvSafeCell } from "@/lib/security";
import { jobStatusRequiresDispositionReason } from "@/lib/dispositionRules";
import { normalizeRequisitionStep } from "@/lib/requisitionWorkflow";
import { useListSearchParam } from "@/lib/useListSearchParam";
import {
  EMPLOYMENT_TYPES,
  JOB_STATUS_STEPS,
  jobDaysOpen,
  type JdTemplateItem,
  type JobRiskRow,
  type JobRow,
} from "@/components/jobs/jobTypes";

type SavedView = { id: number; page: string; name: string; filters: Record<string, string> };
type JobSort = "recent" | "oldest" | "title" | "openings" | "applicants";
type ViewMode = "table" | "workflow";

const SORT_OPTIONS: Array<{ value: JobSort; label: string }> = [
  { value: "recent", label: "Most recent" },
  { value: "oldest", label: "Oldest first" },
  { value: "title", label: "Title A–Z" },
  { value: "openings", label: "Most openings" },
  { value: "applicants", label: "Most applicants" },
];

function JobsPageSkeleton() {
  return (
    <div className="space-y-4">
      <div className="h-14 animate-pulse rounded-2xl bg-white dark:bg-slate-900" />
      <div className="h-12 animate-pulse rounded-2xl bg-white dark:bg-slate-900" />
      <div className="h-96 animate-pulse rounded-2xl bg-white dark:bg-slate-900" />
    </div>
  );
}

function JobsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const { data: jobs = [], error, isLoading, isValidating, mutate } = useSWR<JobRow[]>("/api/jobs", dashboardFetcher);
  const { data: jobRisksData } = useSWR<{ rows?: JobRiskRow[] }>("/api/intelligence/job-risk", dashboardFetcher, {
    revalidateOnFocus: false,
  });
  const { data: meData } = useSWR<{
    user?: { id?: number; user_id?: number; role?: string };
    permissions?: Record<string, boolean>;
  }>("/api/auth/me", dashboardFetcher, { revalidateOnFocus: false });
  const { data: savedViewsData, mutate: mutateViews } = useSWR<{ views: SavedView[] }>(
    "/api/user/saved-views?page=jobs",
    dashboardFetcher,
    { revalidateOnFocus: false }
  );

  // Strictly fail-closed permission check
  const canManage = useMemo(() => {
    if (!meData) return false;
    const role = (meData.user?.role || "").toLowerCase();
    return (
      role === "admin" ||
      role === "workspace_owner" ||
      role === "owner" ||
      meData.permissions?.["jobs.manage"] === true
    );
  }, [meData]);
  const currentUserId = useMemo(() => {
    const id = Number(meData?.user?.user_id ?? meData?.user?.id);
    return Number.isFinite(id) && id > 0 ? id : null;
  }, [meData]);

  const [q, setQ] = useListSearchParam<string>("q", "");
  const [clientFilter, setClientFilter] = useListSearchParam<string>("client", "");
  const [ownerFilter, setOwnerFilter] = useListSearchParam<string>("owner", "");
  const [employmentFilter, setEmploymentFilter] = useListSearchParam<string>("employment", "");
  const [statusFilter, setStatusFilter] = useListSearchParam<string>("status", "all");
  const [sort, setSort] = useListSearchParam<JobSort>("sort", "recent", [
    "recent",
    "oldest",
    "title",
    "openings",
    "applicants",
  ]);
  const rawView = (searchParams.get("view") || "").toLowerCase();
  const viewMode: ViewMode = rawView === "workflow" || rawView === "requisition" ? "workflow" : "table";

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [viewsOpen, setViewsOpen] = useState(false);
  const [newViewName, setNewViewName] = useState("");
  const [bulkStatusValue, setBulkStatusValue] = useState("");

  const [addOpen, setAddOpen] = useState(false);
  const [templatePrefill, setTemplatePrefill] = useState<JdTemplateItem | null>(null);
  const [editingJob, setEditingJob] = useState<JobRow | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [previewJob, setPreviewJob] = useState<JobRow | null>(null);
  const [sendJdJob, setSendJdJob] = useState<JobRow | null>(null);
  const [matchHubJob, setMatchHubJob] = useState<JobRow | null>(null);
  const [pendingDisposition, setPendingDisposition] = useState<{
    mode: "single" | "bulk";
    job?: JobRow;
    ids?: number[];
    nextStatus: string;
    title: string;
    description: string;
  } | null>(null);
  const [toast, setToast] = useState<{ message: string; variant: ToastTone } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const viewsMenuRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((message: string, variant: ToastTone = "success") => {
    setToast({ message, variant });
  }, []);

  // Honor ?new=1 from CommandPalette / MegaMenu / Dashboard quick create
  useEffect(() => {
    if (searchParams.get("new") === "1" && canManage) {
      setTemplatePrefill(null);
      setAddOpen(true);
      const next = new URLSearchParams(searchParams.toString());
      next.delete("new");
      const qs = next.toString();
      router.replace(qs ? `/jobs?${qs}` : "/jobs", { scroll: false });
    }
  }, [searchParams, canManage, router]);

  // '/' focuses search
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable)) return;
      e.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!viewsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (viewsMenuRef.current && !viewsMenuRef.current.contains(e.target as Node)) setViewsOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [viewsOpen]);

  const riskByJobId = useMemo(() => {
    const map = new Map<number, JobRiskRow>();
    for (const row of jobRisksData?.rows ?? []) {
      map.set(Number(row.entity_id), row);
    }
    return map;
  }, [jobRisksData]);

  const clientOptions = useMemo(
    () =>
      Array.from(
        new Set(jobs.map((j) => (j.vendor_name || j.company || "").trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b)),
    [jobs]
  );
  const ownerOptions = useMemo(
    () =>
      Array.from(
        new Set(jobs.map((j) => (j.owner_name || "").trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b)),
    [jobs]
  );

  // Base filtered set (excluding status pill) so pill counts remain live & accurate
  const baseJobs = useMemo(() => {
    const qTokens = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return jobs.filter((j) => {
      if (clientFilter && (j.vendor_name || j.company || "").trim() !== clientFilter) return false;
      if (ownerFilter && (j.owner_name || "").trim() !== ownerFilter) return false;
      if (employmentFilter && (j.employment_type || "Full Time") !== employmentFilter) return false;
      if (qTokens.length > 0) {
        const hay = `${j.title} ${j.company} ${j.vendor_name || ""} ${j.location} ${j.description || ""} ${j.owner_name || ""}`.toLowerCase();
        if (!qTokens.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [jobs, q, clientFilter, ownerFilter, employmentFilter]);

  const pillCounts = useMemo(() => {
    const map: Record<string, number> = { all: baseJobs.length, mine: 0 };
    for (const step of JOB_STATUS_STEPS) map[step] = 0;
    for (const j of baseJobs) {
      if (currentUserId != null && j.created_by_user_id === currentUserId) map.mine += 1;
      const s = normalizeRequisitionStep(j.status);
      map[s] = (map[s] || 0) + 1;
    }
    return map;
  }, [baseJobs, currentUserId]);

  const filteredSortedJobs = useMemo(() => {
    const normFilter = (statusFilter || "all").trim();
    const list = baseJobs.filter((j) => {
      if (!normFilter || normFilter.toLowerCase() === "all") return true;
      if (normFilter.toLowerCase() === "mine") {
        return currentUserId != null && j.created_by_user_id === currentUserId;
      }
      return normalizeRequisitionStep(j.status).toLowerCase() === normFilter.toLowerCase();
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "openings") return Number(b.open_positions ?? 0) - Number(a.open_positions ?? 0);
      if (sort === "applicants") return Number(b.application_count ?? 0) - Number(a.application_count ?? 0);
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return sort === "oldest" ? ta - tb : tb - ta;
    });
    return sorted;
  }, [baseJobs, statusFilter, sort, currentUserId]);

  // Clamp page whenever filtered length changes
  const totalPages = Math.max(1, Math.ceil(filteredSortedJobs.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedJobs = useMemo(
    () => filteredSortedJobs.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredSortedJobs, safePage, pageSize]
  );

  useEffect(() => {
    setPage(1);
  }, [q, clientFilter, ownerFilter, employmentFilter, statusFilter, sort, pageSize]);

  const openTotal = jobs.filter((j) => normalizeRequisitionStep(j.status) === "Open").length;
  const highRiskCount = jobs.filter((j) => {
    const r = riskByJobId.get(j.id);
    return Boolean(r && Number(r.risk_score) >= 75);
  }).length;

  function setViewMode(mode: ViewMode) {
    const next = new URLSearchParams(searchParams.toString());
    if (mode === "workflow") next.set("view", "workflow");
    else next.delete("view");
    const qs = next.toString();
    router.replace(qs ? `/jobs?${qs}` : "/jobs", { scroll: false });
  }

  async function patchJobStatus(job: JobRow, nextStatus: string, dispositionReasonId?: number) {
    try {
      const payload: Record<string, unknown> = { status: nextStatus };
      if (dispositionReasonId != null) payload.disposition_reason_id = dispositionReasonId;
      await apiFetchJson(`/api/jobs/${job.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      showToast(`Updated "${job.title}" → ${nextStatus}.`, "success");
      await mutate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update status.", "error");
    }
  }

  function requestStatusChange(job: JobRow, nextStatus: string) {
    if (nextStatus.toLowerCase() === String(job.status || "").toLowerCase()) return;
    if (jobStatusRequiresDispositionReason(nextStatus)) {
      setPendingDisposition({
        mode: "single",
        job,
        nextStatus,
        title: `${nextStatus === "Closed" ? "Close / Archive" : `Move to ${nextStatus}`}: ${job.title}`,
        description: `Select a disposition reason to move this job to ${nextStatus}.`,
      });
      return;
    }
    void patchJobStatus(job, nextStatus);
  }

  async function handleOpeningsChange(job: JobRow, openings: number) {
    try {
      await apiFetchJson(`/api/jobs/${job.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open_positions: openings }),
      });
      showToast(`Updated openings for "${job.title}" to ${openings}.`, "success");
      await mutate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update openings.", "error");
    }
  }

  async function handleSubmitApproval(job: JobRow) {
    try {
      await apiFetchJson("/api/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: job.id, notes: "Submitted from Jobs workflow" }),
      });
      showToast(`Submitted "${job.title}" for approval.`, "success");
      await mutate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not submit for approval.", "error");
    }
  }

  async function handleClone(job: JobRow) {
    try {
      const res = await apiFetchJson<{ job: JobRow }>(`/api/jobs/${job.id}/clone`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "Draft" }),
      });
      showToast(`Cloned "${job.title}" as Draft.`, "success");
      await mutate();
      if (res.job?.id) router.push(`/jobs/${res.job.id}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to clone job.", "error");
    }
  }

  async function handleDelete(job: JobRow) {
    if (!(await appConfirm(`Permanently delete "${job.title}" and all linked applications?`))) return;
    try {
      await apiFetchJson(`/api/jobs/${job.id}`, { method: "DELETE" });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
      showToast(`Deleted "${job.title}".`, "success");
      await mutate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to delete job.", "error");
    }
  }

  async function copyCareersLink(job?: JobRow) {
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const url = job ? `${origin}/careers/job/${job.id}` : `${origin}/careers`;
      await navigator.clipboard.writeText(url);
      showToast(job ? "Job careers link copied." : "Public careers link copied.", "success");
    } catch {
      showToast("Could not copy careers link.", "error");
    }
  }

  async function applyBulkStatus(nextStatus: string, dispositionReasonId?: number) {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    try {
      const payloadJobs = ids.map((id) => ({
        id,
        status: nextStatus,
        ...(dispositionReasonId != null ? { disposition_reason_id: dispositionReasonId } : {}),
      }));
      const res = await apiFetchJson<{ results: Array<{ id: number; ok: boolean; error?: string }> }>("/api/jobs/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs: payloadJobs }),
      });
      const okCount = res.results.filter((r) => r.ok).length;
      const failCount = res.results.length - okCount;
      if (failCount === 0) {
        showToast(`Updated ${okCount} job${okCount === 1 ? "" : "s"} → ${nextStatus}.`, "success");
      } else {
        showToast(`Updated ${okCount}/${res.results.length} jobs (${failCount} skipped/blocked).`, "partial");
      }
      setBulkStatusValue("");
      setSelectedIds(new Set());
      await mutate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Bulk status update failed.", "error");
    }
  }

  async function handleBulkOpenings() {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const raw = await appPrompt(`Set open positions for ${ids.length} selected job(s) (1–1000):`, "1", { title: "Update open positions", confirmLabel: "Apply" });
    if (raw === null) return;
    const n = Number(raw.trim());
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      showToast("Enter a whole number between 1 and 1000.", "error");
      return;
    }
    try {
      const res = await apiFetchJson<{ results: Array<{ id: number; ok: boolean }> }>("/api/jobs/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs: ids.map((id) => ({ id, open_positions: n })) }),
      });
      const okCount = res.results.filter((r) => r.ok).length;
      showToast(`Updated openings on ${okCount}/${ids.length} job(s).`, okCount === ids.length ? "success" : "partial");
      setSelectedIds(new Set());
      await mutate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update openings.", "error");
    }
  }

  async function handleBulkDelete() {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (!(await appConfirm(`Permanently delete ${ids.length} selected job(s) and their applications?`))) return;
    try {
      const res = await apiFetchJson<{ deleted_count: number; requested_count: number }>("/api/jobs/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const partial = res.deleted_count < res.requested_count;
      showToast(
        partial
          ? `Deleted ${res.deleted_count} of ${res.requested_count} jobs (some were outside your scope).`
          : `Deleted ${res.deleted_count} job(s).`,
        partial ? "partial" : "success"
      );
      setSelectedIds(new Set());
      await mutate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Bulk delete failed.", "error");
    }
  }

  function exportCsv() {
    const header = ["ID", "Title", "Client", "Company", "Location", "Owner", "Applicants", "Openings", "Employment Type", "Status", "Days Open"];
    const lines = [header.map(csvSafeCell).join(",")];
    for (const j of filteredSortedJobs) {
      lines.push(
        [
          j.id,
          j.title,
          j.vendor_name || "",
          j.company,
          j.location,
          j.owner_name || "",
          j.application_count ?? 0,
          j.open_positions ?? 1,
          j.employment_type || "Full Time",
          j.status,
          jobDaysOpen(j.created_at),
        ]
          .map((v) => csvSafeCell(String(v ?? "")))
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aasthix-jobs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${filteredSortedJobs.length} job rows.`, "success");
  }

  async function saveCurrentView() {
    const name = newViewName.trim();
    if (!name) return;
    try {
      await apiFetchJson("/api/user/saved-views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          page: "jobs",
          name,
          filters: { q, client: clientFilter, owner: ownerFilter, employment: employmentFilter, status: statusFilter, sort },
        }),
      });
      setNewViewName("");
      showToast(`Saved view "${name}".`, "success");
      await mutateViews();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not save view.", "error");
    }
  }

  const returnToQs = useMemo(() => {
    const qs = searchParams.toString();
    return qs ? `/jobs?${qs}` : "/jobs";
  }, [searchParams]);

  const savedViews = savedViewsData?.views ?? [];

  return (
    <AccessGate permissionKey="jobs.view">
      {toast ? <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} /> : null}

      <DispositionReasonModal
        open={Boolean(pendingDisposition)}
        reasonSet="job_close"
        title={pendingDisposition?.title || "Job status change"}
        description={pendingDisposition?.description}
        confirmLabel="Confirm"
        onClose={() => setPendingDisposition(null)}
        onConfirm={async (reasonId) => {
          const current = pendingDisposition;
          setPendingDisposition(null);
          if (!current) return;
          if (current.mode === "single" && current.job) {
            await patchJobStatus(current.job, current.nextStatus, reasonId);
          } else if (current.mode === "bulk") {
            await applyBulkStatus(current.nextStatus, reasonId);
          }
        }}
      />

      <JdTemplatesModal
        open={templatesOpen}
        canManage={canManage}
        onClose={() => setTemplatesOpen(false)}
        onJobCreated={() => {
          showToast("Draft job created from template.", "success");
          void mutate();
        }}
        onUseTemplate={(tpl) => {
          setTemplatePrefill(tpl);
          setAddOpen(true);
        }}
      />

      <JobForm
        open={addOpen}
        onClose={() => {
          setAddOpen(false);
          setTemplatePrefill(null);
        }}
        initialTemplate={templatePrefill}
        onCreated={(_job, warning) => {
          showToast(warning ? `Job created. ${warning}` : "Job created.", warning ? "partial" : "success");
          void mutate();
        }}
      />

      <JobForm
        open={Boolean(editingJob)}
        mode="edit"
        initialJob={editingJob}
        onClose={() => setEditingJob(null)}
        onCreated={(_job, warning) => {
          showToast(warning ? `Job updated. ${warning}` : "Job updated.", warning ? "partial" : "success");
          void mutate();
        }}
      />

      <JdPreviewDrawer
        job={previewJob}
        canEdit={Boolean(previewJob && canManage && previewJob.can_edit !== false)}
        onClose={() => setPreviewJob(null)}
        onEdit={(job) => setEditingJob(job)}
        onMatch={(job) => setMatchHubJob(job)}
        onCopyCareersLink={(job) => void copyCareersLink(job)}
      />

      <SendJdModal
        job={sendJdJob}
        onClose={() => setSendJdJob(null)}
        onSent={(msg, tone) => showToast(msg, tone)}
      />

      {matchHubJob ? (
        <JobMatchHubModal
          open
          job={{
            id: matchHubJob.id,
            title: matchHubJob.title,
            company: matchHubJob.company,
            location: matchHubJob.location,
            description: matchHubJob.description ?? null,
          }}
          onClose={() => {
            setMatchHubJob(null);
            void mutate();
          }}
        />
      ) : null}

      <div className="mx-auto max-w-[1680px] space-y-4 pb-24">
        {/* Compact Header */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Jobs</h1>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {error ? (
                <span className="text-rose-600">{(error as Error).message || "Failed to load jobs"}</span>
              ) : isLoading ? (
                "Loading roles…"
              ) : (
                <>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{jobs.length}</span> roles ·{" "}
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">{openTotal}</span> open ·{" "}
                  <span className="font-semibold text-amber-700 dark:text-amber-300">{highRiskCount}</span> high risk
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setTemplatesOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden />
              JD templates
            </button>
            <button
              type="button"
              onClick={() => void copyCareersLink()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden />
              Careers link
            </button>
            <button
              type="button"
              onClick={() => void mutate()}
              aria-label="Refresh jobs"
              className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2 text-slate-600 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className={["h-4 w-4", isValidating ? "animate-spin" : ""].join(" ")} aria-hidden />
            </button>
            {canManage ? (
              <button
                type="button"
                onClick={() => {
                  setTemplatePrefill(null);
                  setAddOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#0d5f59]"
              >
                <Plus className="h-4 w-4" aria-hidden />
                Add job
              </button>
            ) : null}
          </div>
        </header>

        {/* Single Sticky Toolbar */}
        <div className="sticky top-[4.25rem] z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white/95 p-2.5 shadow-sm backdrop-blur dark:border-slate-700 dark:bg-slate-900/95">
          <div className="relative min-w-[210px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden />
            <input
              ref={searchRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search role, client, location, skills…"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-1.5 pl-8 pr-7 text-xs text-slate-900 outline-none focus:border-[#0f766e] focus:bg-white dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            {q ? (
              <button
                type="button"
                onClick={() => setQ("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
          </div>

          <select
            value={clientFilter}
            onChange={(e) => setClientFilter(e.target.value)}
            aria-label="Filter by client"
            className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="">Client: All</option>
            {clientOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            value={ownerFilter}
            onChange={(e) => setOwnerFilter(e.target.value)}
            aria-label="Filter by owner"
            className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="">Owner: All</option>
            {ownerOptions.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>

          <select
            value={employmentFilter}
            onChange={(e) => setEmploymentFilter(e.target.value)}
            aria-label="Filter by employment type"
            className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="">Employment: All</option>
            {EMPLOYMENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as JobSort)}
            aria-label="Sort jobs"
            className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Sort: {opt.label}
              </option>
            ))}
          </select>

          {/* Saved Views Dropdown */}
          <div className="relative" ref={viewsMenuRef}>
            <button
              type="button"
              onClick={() => setViewsOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Bookmark className="h-3.5 w-3.5 opacity-70" aria-hidden />
              Saved views
              <ChevronDown className="h-3 w-3 opacity-60" aria-hidden />
            </button>
            {viewsOpen ? (
              <div className="absolute right-0 top-full z-30 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <div className="max-h-44 space-y-1 overflow-y-auto">
                  {savedViews.length === 0 ? (
                    <p className="px-2 py-2 text-xs text-slate-500">No saved views yet.</p>
                  ) : (
                    savedViews.map((v) => (
                      <div key={v.id} className="flex items-center justify-between gap-1 rounded-lg px-2 py-1 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            const f = v.filters || {};
                            setQ(f.q || "");
                            setClientFilter(f.client || "");
                            setOwnerFilter(f.owner || "");
                            setEmploymentFilter(f.employment || "");
                            setStatusFilter(f.status || "all");
                            if (f.sort) setSort(f.sort as JobSort);
                            setViewsOpen(false);
                          }}
                          className="truncate text-left text-xs font-medium text-slate-800 dark:text-slate-200"
                        >
                          {v.name}
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete view ${v.name}`}
                          onClick={async () => {
                            await apiFetchJson(`/api/user/saved-views?id=${v.id}`, { method: "DELETE" }).catch(() => {});
                            void mutateViews();
                          }}
                          className="p-0.5 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden />
                        </button>
                      </div>
                    ))
                  )}
                </div>
                <div className="mt-2 flex gap-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
                  <input
                    value={newViewName}
                    onChange={(e) => setNewViewName(e.target.value)}
                    placeholder="Save current filters…"
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => void saveCurrentView()}
                    className="rounded-lg bg-[#0f766e] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#0d5f59]"
                  >
                    Save
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Table | Workflow Toggle */}
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={[
                "rounded-lg px-2.5 py-1 text-xs font-semibold transition",
                viewMode === "table"
                  ? "bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-slate-100"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400",
              ].join(" ")}
            >
              Table
            </button>
            <button
              type="button"
              onClick={() => setViewMode("workflow")}
              className={[
                "rounded-lg px-2.5 py-1 text-xs font-semibold transition",
                viewMode === "workflow"
                  ? "bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-slate-100"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400",
              ].join(" ")}
            >
              Workflow
            </button>
          </div>

          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Download className="h-3.5 w-3.5 opacity-70" aria-hidden />
            Export
          </button>
        </div>

        {/* Lifecycle Quick Pills */}
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: "all", label: "All", count: pillCounts.all },
            { id: "mine", label: "My jobs", count: pillCounts.mine },
            ...JOB_STATUS_STEPS.map((s) => ({ id: s, label: s, count: pillCounts[s] || 0 })),
          ].map((p) => {
            const active = (statusFilter || "all").toLowerCase() === p.id.toLowerCase();
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setStatusFilter(p.id)}
                className={[
                  "inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition",
                  active
                    ? "border-[#0d3b38] bg-[#0d3b38] text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300",
                ].join(" ")}
              >
                <span>{p.label}</span>
                <span className={active ? "opacity-85" : "text-slate-400"}>({p.count})</span>
              </button>
            );
          })}
        </div>

        {/* Main Content */}
        {isLoading ? (
          <JobsPageSkeleton />
        ) : viewMode === "workflow" ? (
          <JobsWorkflowView
            jobs={filteredSortedJobs}
            allJobsForCounts={baseJobs}
            activeStep={statusFilter}
            onStepChange={(step) => setStatusFilter(step)}
            canManage={canManage}
            onInlineStatusChange={requestStatusChange}
            onOpeningsChange={(job, next) => void handleOpeningsChange(job, next)}
            onSubmitApproval={(job) => void handleSubmitApproval(job)}
            returnToQs={returnToQs}
          />
        ) : (
          <JobsTable
            jobs={pagedJobs}
            totalCount={filteredSortedJobs.length}
            page={safePage}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            sort={sort}
            onToggleAgeSort={() => setSort(sort === "recent" ? "oldest" : "recent")}
            currentUserId={currentUserId}
            canManage={canManage}
            riskByJobId={riskByJobId}
            selectedIds={selectedIds}
            onToggleSelect={(id) =>
              setSelectedIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            onToggleSelectAllVisible={(ids) =>
              setSelectedIds((prev) => {
                const allSelected = ids.length > 0 && ids.every((id) => prev.has(id));
                const next = new Set(prev);
                if (allSelected) ids.forEach((id) => next.delete(id));
                else ids.forEach((id) => next.add(id));
                return next;
              })
            }
            onInlineStatusChange={requestStatusChange}
            onPreviewJd={(job) => setPreviewJob(job)}
            onMatch={(job) => setMatchHubJob(job)}
            onEdit={(job) => setEditingJob(job)}
            onClone={(job) => void handleClone(job)}
            onSendJd={(job) => setSendJdJob(job)}
            onCopyCareersLink={(job) => void copyCareersLink(job)}
            onArchiveClose={(job) => requestStatusChange(job, "Closed")}
            onDelete={(job) => void handleDelete(job)}
            returnToQs={returnToQs}
          />
        )}

        {/* Floating Dark-Teal Bulk Action Bar */}
        {canManage && selectedIds.size > 0 ? (
          <div className="fixed bottom-5 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-wrap items-center gap-3 rounded-full bg-[#0d3b38] px-5 py-2.5 text-xs font-semibold text-white shadow-2xl">
            <span className="whitespace-nowrap text-teal-200">{selectedIds.size} selected</span>
            <span className="h-4 w-px bg-white/20" aria-hidden />
            <select
              value={bulkStatusValue}
              aria-label="Bulk set status"
              onChange={(e) => {
                const next = e.target.value;
                setBulkStatusValue(next);
                if (!next) return;
                if (jobStatusRequiresDispositionReason(next)) {
                  setPendingDisposition({
                    mode: "bulk",
                    ids: Array.from(selectedIds),
                    nextStatus: next,
                    title: `Move ${selectedIds.size} job(s) to ${next}`,
                    description: `Select a disposition reason to apply "${next}" to the selected jobs.`,
                  });
                } else {
                  void applyBulkStatus(next);
                }
              }}
              className="cursor-pointer rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white outline-none hover:bg-white/20"
            >
              <option value="" className="bg-white text-slate-900">
                Set status ▾
              </option>
              {JOB_STATUS_STEPS.map((s) => (
                <option key={s} value={s} className="bg-white text-slate-900">
                  {s}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleBulkOpenings()}
              className="whitespace-nowrap rounded-full px-2.5 py-1 hover:bg-white/15"
            >
              Update openings
            </button>
            <button
              type="button"
              onClick={() =>
                setPendingDisposition({
                  mode: "bulk",
                  ids: Array.from(selectedIds),
                  nextStatus: "Closed",
                  title: `Archive / Close ${selectedIds.size} job(s)`,
                  description: "Select a disposition reason to close the selected jobs.",
                })
              }
              className="whitespace-nowrap rounded-full px-2.5 py-1 hover:bg-white/15"
            >
              Archive / Close
            </button>
            <button
              type="button"
              onClick={() => void handleBulkDelete()}
              className="whitespace-nowrap rounded-full px-2.5 py-1 text-rose-300 hover:bg-rose-500/20"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="whitespace-nowrap rounded-full px-2.5 py-1 text-white/75 hover:bg-white/15 hover:text-white"
            >
              Clear
            </button>
          </div>
        ) : null}
      </div>
    </AccessGate>
  );
}

export default function JobsPage() {
  return (
    <Suspense fallback={<JobsPageSkeleton />}>
      <JobsPageInner />
    </Suspense>
  );
}
