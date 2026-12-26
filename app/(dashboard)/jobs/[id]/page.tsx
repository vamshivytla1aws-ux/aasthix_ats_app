"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import {
  Archive,
  ArrowLeft,
  Copy,
  ExternalLink,
  Lock,
  Mail,
  Pencil,
  Share2,
  Sparkles,
  Trash2,
} from "lucide-react";
import AccessGate from "@/components/AccessGate";
import Toast, { type ToastTone } from "@/components/Toast";
import JobForm from "@/components/JobForm";
import JobMatchHubModal from "@/components/JobMatchHubModal";
import SendJdModal from "@/components/jobs/SendJdModal";
import SocialShareModal from "@/components/jobs/SocialShareModal";
import DispositionReasonModal from "@/components/DispositionReasonModal";
import ApprovalPanel from "@/components/enterprise/ApprovalPanel";
import JobTeamPanel from "@/components/enterprise/JobTeamPanel";
import JobInterviewRoundsPanel from "@/components/JobInterviewRoundsPanel";
import JobQuestionsTab, { type JobQuestionRow } from "@/components/jobs/JobQuestionsTab";
import { SingleMatchHistoryTable } from "@/components/SingleMatchHistoryTable";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { listReturnHref } from "@/lib/useListSearchParam";
import { jobStatusRequiresDispositionReason } from "@/lib/dispositionRules";
import {
  jobDaysOpen,
  jobStatusOptionsForSelect,
  jobStatusPillClass,
  type JobRow,
} from "@/components/jobs/jobTypes";

type JobDetailRow = JobRow & {
  pipeline_wip_limits?: Record<string, number> | null;
};

type JobStats = {
  total_applications: number;
  stage_counts: Record<string, number>;
  last_activity_at: string | null;
};

type DetailTabId = "overview" | "pipeline" | "rounds" | "questions" | "matching";

const STAGE_TILES = [
  { key: "applied", stage: "Applied", label: "Applied", box: "border-sky-100 bg-sky-50/70 dark:border-sky-900/50 dark:bg-sky-950/30", num: "text-sky-700 dark:text-sky-300" },
  { key: "screening", stage: "Screening", label: "Screening", box: "border-teal-100 bg-teal-50/70 dark:border-teal-900/50 dark:bg-teal-950/30", num: "text-[#0f766e] dark:text-teal-300" },
  { key: "screening_failed", stage: "Screening Failed", label: "Scr. Failed", box: "border-amber-100 bg-amber-50/70 dark:border-amber-900/50 dark:bg-amber-950/30", num: "text-amber-700 dark:text-amber-300" },
  { key: "interview", stage: "Interview", label: "Interview", box: "border-indigo-100 bg-indigo-50/70 dark:border-indigo-900/50 dark:bg-indigo-950/30", num: "text-indigo-700 dark:text-indigo-300" },
  { key: "selected", stage: "Selected", label: "Selected", box: "border-emerald-100 bg-emerald-50/70 dark:border-emerald-900/50 dark:bg-emerald-950/30", num: "text-emerald-700 dark:text-emerald-300" },
  { key: "rejected", stage: "Rejected", label: "Rejected", box: "border-slate-200 bg-slate-50/80 dark:border-slate-700 dark:bg-slate-800/50", num: "text-slate-600 dark:text-slate-300" },
] as const;

export default function JobDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <div className="h-36 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900" />
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-4" />
            <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-8" />
          </div>
        </div>
      }
    >
      <JobDetailInner />
    </Suspense>
  );
}

function JobDetailInner() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const backToJobs = listReturnHref("/jobs", searchParams.get("returnTo"));
  const jobId = Number(params?.id);
  const isValidId = useMemo(() => Number.isInteger(jobId) && jobId > 0, [jobId]);

  const [tab, setTab] = useState<DetailTabId>("overview");
  const [matchHubOpen, setMatchHubOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [sendJdOpen, setSendJdOpen] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [jobDisposition, setJobDisposition] = useState<{ nextStatus: string } | null>(null);
  const [toast, setToast] = useState<{ message: string; variant: ToastTone } | null>(null);

  const showToast = useCallback((message: string, variant: ToastTone = "success") => {
    setToast({ message, variant });
  }, []);

  // Honor ?cloned=1 after clone redirect so toast isn't lost on unmount
  useEffect(() => {
    if (searchParams.get("cloned") === "1") {
      showToast("Job cloned as Draft.", "success");
      const next = new URLSearchParams(searchParams.toString());
      next.delete("cloned");
      const qs = next.toString();
      router.replace(qs ? `/jobs/${jobId}?${qs}` : `/jobs/${jobId}`, { scroll: false });
    }
  }, [searchParams, jobId, router, showToast]);

  const { data: meData } = useSWR<{
    user?: { id?: number; user_id?: number; role?: string };
    permissions?: Record<string, boolean>;
  }>("/api/auth/me", dashboardFetcher, { revalidateOnFocus: false });

  const {
    data: job,
    error: jobError,
    isLoading: jobLoading,
    mutate: mutateJob,
  } = useSWR<JobDetailRow>(isValidId ? `/api/jobs/${jobId}` : null, dashboardFetcher);

  const {
    data: stats,
    error: statsError,
    isLoading: statsLoading,
    mutate: mutateStats,
  } = useSWR<JobStats>(isValidId ? `/api/jobs/${jobId}/stats` : null, dashboardFetcher);

  const {
    data: qPayload,
    isLoading: qLoading,
    mutate: mutateQuestions,
  } = useSWR<{ questions: JobQuestionRow[] }>(
    isValidId ? `/api/jobs/${jobId}/interview-questions` : null,
    dashboardFetcher
  );

  const {
    data: historyData,
    isLoading: historyLoading,
    mutate: mutateHistory,
  } = useSWR<{ runs: any[]; migration_required?: boolean }>(
    isValidId ? `/api/jobs/${jobId}/single-match-check/history` : null,
    dashboardFetcher
  );

  const { data: skillProfileData } = useSWR<{
    profile?: { must_have_skills?: string | null; nice_to_have_skills?: string | null } | null;
  }>(isValidId && job?.can_edit !== false ? `/api/jobs/${jobId}/skill-matches?limit=1` : null, dashboardFetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  // Strictly fail-closed checks
  const currentUserId = useMemo(() => {
    const id = Number(meData?.user?.user_id ?? meData?.user?.id);
    return Number.isFinite(id) && id > 0 ? id : null;
  }, [meData]);

  const meCanManage = useMemo(() => {
    if (!meData) return false;
    const role = (meData.user?.role || "").toLowerCase();
    return (
      role === "admin" ||
      role === "workspace_owner" ||
      role === "owner" ||
      meData.permissions?.["jobs.manage"] === true
    );
  }, [meData]);

  const canApprove = useMemo(() => {
    if (!meData) return false;
    const role = (meData.user?.role || "").toLowerCase();
    return (
      role === "admin" ||
      role === "workspace_owner" ||
      role === "owner" ||
      meData.permissions?.["approvals.manage"] === true
    );
  }, [meData]);

  const canManage = Boolean(meCanManage && job?.can_edit !== false);
  const isReadOnlyLocked = Boolean(meData && job && job.can_edit === false);

  async function patchStatus(nextStatus: string, dispositionReasonId?: number) {
    try {
      const body: Record<string, unknown> = { status: nextStatus };
      if (dispositionReasonId != null) body.disposition_reason_id = dispositionReasonId;
      await apiFetchJson(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      await mutateJob();
      await mutateStats();
      showToast(`Status updated to "${nextStatus}".`, "success");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to update status.", "error");
    }
  }

  function requestStatusChange(nextStatus: string) {
    if (!job || nextStatus.toLowerCase() === String(job.status || "").toLowerCase()) return;
    if (jobStatusRequiresDispositionReason(nextStatus)) {
      setJobDisposition({ nextStatus });
      return;
    }
    void patchStatus(nextStatus);
  }

  async function copyCareersLink() {
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      await navigator.clipboard.writeText(`${origin}/careers/job/${jobId}`);
      showToast("Public careers link copied.", "success");
    } catch {
      showToast("Could not copy link.", "error");
    }
  }

  async function handleClone() {
    setCloning(true);
    try {
      const res = await apiFetchJson<{ job: { id: number } }>(`/api/jobs/${jobId}/clone`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "Draft" }),
      });
      router.push(`/jobs/${res.job.id}?cloned=1`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to clone job.", "error");
      setCloning(false);
    }
  }

  async function handleDelete() {
    if (!job) return;
    if (!(await appConfirm(`Permanently delete "${job.title}" and all linked applications?`))) return;
    try {
      await apiFetchJson(`/api/jobs/${jobId}`, { method: "DELETE" });
      router.push("/jobs");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to delete job.", "error");
    }
  }

  if (!isValidId) {
    return (
      <AccessGate permissionKey="jobs.view">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900">
          <div className="text-base font-semibold text-slate-900 dark:text-slate-100">Invalid job id</div>
          <Link href={backToJobs} className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-[#0f766e] hover:underline">
            <ArrowLeft className="h-4 w-4" aria-hidden /> Back to Jobs
          </Link>
        </div>
      </AccessGate>
    );
  }

  if (jobLoading) {
    return (
      <AccessGate permissionKey="jobs.view">
        <div className="space-y-4">
          <div className="h-36 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900" />
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-4" />
            <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-8" />
          </div>
        </div>
      </AccessGate>
    );
  }

  if (jobError || !job) {
    return (
      <AccessGate permissionKey="jobs.view">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900">
          <div className="text-base font-semibold text-slate-900 dark:text-slate-100">Unable to load job</div>
          <p className="mt-1 text-sm text-rose-600 dark:text-rose-400">{(jobError as Error)?.message || "Job not found"}</p>
          <Link href={backToJobs} className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-[#0f766e] hover:underline">
            <ArrowLeft className="h-4 w-4" aria-hidden /> Back to Jobs
          </Link>
        </div>
      </AccessGate>
    );
  }

  const mustHaveSkills = (skillProfileData?.profile?.must_have_skills || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const questions = qPayload?.questions ?? [];
  const totalApps = stats?.total_applications ?? 0;
  const interviewCount = stats?.stage_counts?.interview ?? 0;
  const daysOpen = jobDaysOpen(job.created_at);
  const isPublicOpen = (job.status || "").toLowerCase() === "open" && Number(job.open_positions ?? 0) > 0;

  const TABS: Array<{ id: DetailTabId; label: string; count?: number }> = [
    { id: "overview", label: "Overview & JD" },
    { id: "pipeline", label: "Pipeline & Candidates", count: totalApps },
    { id: "rounds", label: "Interviews & Rounds" },
    { id: "questions", label: "AI Questions", count: questions.length > 0 ? questions.length : undefined },
    { id: "matching", label: "Matching & AI" },
  ];

  return (
    <AccessGate permissionKey="jobs.view">
      {toast ? <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} /> : null}

      <JobForm
        open={editOpen}
        mode="edit"
        initialJob={job}
        onClose={() => setEditOpen(false)}
        onCreated={(_updated, warning) => {
          showToast(warning ? `Job updated. ${warning}` : "Job updated.", warning ? "partial" : "success");
          void mutateJob();
          void mutateQuestions();
          void mutateStats();
        }}
      />

      <SendJdModal
        job={sendJdOpen ? job : null}
        onClose={() => setSendJdOpen(false)}
        onSent={(msg, tone) => showToast(msg, tone)}
      />

      <SocialShareModal
        open={shareOpen}
        job={job}
        onClose={() => setShareOpen(false)}
        onToast={(message, variant = "success") => showToast(message, variant)}
      />

      <DispositionReasonModal
        open={jobDisposition !== null}
        reasonSet="job_close"
        title="Job status change"
        description={`Select why this job is moving to "${jobDisposition?.nextStatus ?? ""}".`}
        confirmLabel="Update status"
        onClose={() => setJobDisposition(null)}
        onConfirm={async (reasonId) => {
          if (!jobDisposition) return;
          const next = jobDisposition.nextStatus;
          setJobDisposition(null);
          await patchStatus(next, reasonId);
        }}
      />

      <JobMatchHubModal
        job={job}
        open={matchHubOpen}
        onClose={() => {
          setMatchHubOpen(false);
          void mutateHistory();
          void mutateStats();
        }}
      />

      <div className="mx-auto max-w-[1600px] space-y-4">
        {/* Top breadcrumb */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href={backToJobs}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-[#0f766e] dark:text-slate-400 dark:hover:text-teal-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            Back to Jobs
          </Link>
          {isReadOnlyLocked ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300">
              <Lock className="h-3 w-3" aria-hidden />
              Read-only (outside your edit scope)
            </span>
          ) : null}
        </div>

        {/* Unified Hero Header Card */}
        <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0 flex-1 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">{job.title}</h1>
                {canManage ? (
                  <select
                    value={job.status}
                    aria-label="Job status"
                    onChange={(e) => requestStatusChange(e.target.value)}
                    className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-xs font-semibold outline-none focus:ring-2 focus:ring-[#0f766e]/25 ${jobStatusPillClass(
                      job.status
                    )}`}
                  >
                    {jobStatusOptionsForSelect(job.status).map((s) => (
                      <option key={s} value={s} className="bg-white text-slate-900">
                        {s}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${jobStatusPillClass(job.status)}`}>
                    {job.status}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                {job.vendor_id ? (
                  <Link href={`/clients/${job.vendor_id}`} className="font-semibold text-[#0f766e] hover:underline dark:text-teal-400">
                    {job.vendor_name || job.company}
                  </Link>
                ) : (
                  <span className="font-medium text-slate-700 dark:text-slate-300">{job.company}</span>
                )}
                <span>· {job.location}</span>
                <span>· {job.employment_type || "Full Time"}</span>
                {job.experience_requirement?.trim() ? <span>· {job.experience_requirement.trim()}</span> : null}
                <span>· Owner: {job.owner_name || "Unassigned"}</span>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Link
                  href={`/pipeline?job_id=${jobId}`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59]"
                >
                  Open Pipeline
                </Link>
                <button
                  type="button"
                  onClick={() => setMatchHubOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />
                  Match Candidates
                </button>
                <button
                  type="button"
                  onClick={() => void copyCareersLink()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                  Copy careers link
                </button>
                {canManage ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setSendJdOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Mail className="h-3.5 w-3.5" aria-hidden />
                      Send JD
                    </button>
                    <button
                      type="button"
                      onClick={() => setShareOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Share2 className="h-3.5 w-3.5" aria-hidden />
                      Share
                    </button>
                    <button
                      type="button"
                      disabled={cloning}
                      onClick={() => void handleClone()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden />
                      {cloning ? "Cloning…" : "Clone"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden />
                      Edit
                    </button>
                  </>
                ) : null}
              </div>
            </div>

            {/* 4 KPI Tiles */}
            <div className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-4 lg:w-[410px]">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Openings</div>
                <div className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">{job.open_positions ?? 1}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Applicants</div>
                <div className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">{totalApps}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Interviews</div>
                <div className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">{interviewCount}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Days Open</div>
                <div className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">{daysOpen}d</div>
              </div>
            </div>
          </div>
        </header>

        {/* Main 2-column body */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
          {/* Left sticky rail */}
          <aside className="space-y-4 lg:sticky lg:top-20 lg:col-span-4">
            <div id="job-approvals">
              <ApprovalPanel
                jobId={jobId}
                jobStatus={job.status || ""}
                canManage={canManage}
                canApprove={canApprove}
                currentUserId={currentUserId}
                onStatusChange={() => void mutateJob()}
                onToast={(msg, v) => showToast(msg, v)}
              />
            </div>

            <JobTeamPanel
              jobId={jobId}
              canManage={canManage}
              onToast={(msg, v) => showToast(msg, v)}
            />

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Careers Portal</h3>
              <div className="mt-2 flex items-center gap-2 text-xs">
                <span className={["h-2 w-2 rounded-full", isPublicOpen ? "bg-emerald-500" : "bg-slate-300"].join(" ")} />
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  {isPublicOpen ? "Eligible for public careers page" : "Not open for public applications"}
                </span>
              </div>
              <Link
                href={`/careers/job/${jobId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                Open live page
                <ExternalLink className="h-3 w-3" aria-hidden />
              </Link>

              {canManage ? (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                  {job.status !== "Closed" ? (
                    <button
                      type="button"
                      onClick={() => requestStatusChange("Closed")}
                      className="inline-flex items-center gap-1 font-semibold text-amber-700 hover:underline dark:text-amber-300"
                    >
                      <Archive className="h-3.5 w-3.5" aria-hidden />
                      Archive / Close
                    </button>
                  ) : (
                    <span className="text-slate-400">Closed</span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    className="inline-flex items-center gap-1 font-semibold text-rose-600 hover:underline dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    Delete
                  </button>
                </div>
              ) : null}
            </div>
          </aside>

          {/* Right tabbed workspace */}
          <section className="min-w-0 lg:col-span-8">
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
              <div
                role="tablist"
                aria-label="Job detail sections"
                className="flex gap-1 overflow-x-auto border-b border-slate-200 px-4 pt-1 dark:border-slate-700"
              >
                {TABS.map((t) => {
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTab(t.id)}
                      className={[
                        "relative shrink-0 whitespace-nowrap border-b-2 px-3 py-3 text-xs font-semibold transition",
                        active
                          ? "border-[#0f766e] text-[#0f766e] dark:border-teal-400 dark:text-teal-400"
                          : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200",
                      ].join(" ")}
                    >
                      {t.label}
                      {t.count !== undefined ? (
                        <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {t.count}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div className="p-5">
                {tab === "overview" ? (
                  <div className="space-y-5">
                    {/* Clickable 6-stage strip */}
                    {statsError ? (
                      <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                        Could not load pipeline stage stats.
                      </div>
                    ) : statsLoading ? (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                        {STAGE_TILES.map((s) => (
                          <div key={s.key} className="h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
                        ))}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                        {STAGE_TILES.map((s) => (
                          <Link
                            key={s.key}
                            href={`/pipeline?job_id=${jobId}&stage=${encodeURIComponent(s.stage)}`}
                            className={`rounded-xl border px-3 py-2.5 transition hover:shadow-sm ${s.box}`}
                          >
                            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">{s.label}</div>
                            <div className={`mt-0.5 text-xl font-bold ${s.num}`}>
                              {stats?.stage_counts?.[s.key] ?? 0}
                            </div>
                          </Link>
                        ))}
                      </div>
                    )}

                    {mustHaveSkills.length > 0 ? (
                      <div>
                        <h3 className="mb-2 text-xs font-bold text-slate-900 dark:text-slate-100">Must-have Skills</h3>
                        <div className="flex flex-wrap gap-1.5">
                          {mustHaveSkills.map((skill) => (
                            <span
                              key={skill}
                              className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              {skill}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div>
                      <h3 className="mb-2 text-sm font-bold text-slate-900 dark:text-slate-100">Job Description</h3>
                      {job.description?.trim() ? (
                        <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                          {job.description}
                        </div>
                      ) : (
                        <p className="text-sm text-slate-500 dark:text-slate-400">No job description provided yet.</p>
                      )}
                    </div>
                  </div>
                ) : null}

                {tab === "pipeline" ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          Pipeline &amp; Candidates ({totalApps})
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Click any stage to jump straight into this job&apos;s filtered Pipeline board.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Link
                          href={`/interviews?job_id=${jobId}`}
                          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          Interviews Desk
                        </Link>
                        <Link
                          href={`/pipeline?job_id=${jobId}`}
                          className="rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59]"
                        >
                          Open Pipeline Board →
                        </Link>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {STAGE_TILES.map((s) => (
                        <Link
                          key={s.key}
                          href={`/pipeline?job_id=${jobId}&stage=${encodeURIComponent(s.stage)}`}
                          className={`rounded-xl border px-4 py-3 transition hover:shadow-sm ${s.box}`}
                        >
                          <div className="text-xs font-medium text-slate-600 dark:text-slate-300">{s.label}</div>
                          <div className={`mt-1 text-2xl font-bold ${s.num}`}>
                            {stats?.stage_counts?.[s.key] ?? 0}
                          </div>
                        </Link>
                      ))}
                    </div>

                    {stats?.last_activity_at ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Last pipeline activity: {new Date(stats.last_activity_at).toLocaleString("en-IN")}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {tab === "rounds" ? (
                  <JobInterviewRoundsPanel
                    jobId={jobId}
                    canManage={canManage}
                    pipelineWipLimits={job.pipeline_wip_limits ?? null}
                    onSavedWip={() => void mutateJob()}
                    onToast={(msg, v) => showToast(msg, v)}
                  />
                ) : null}

                {tab === "questions" ? (
                  <JobQuestionsTab
                    jobId={jobId}
                    questions={questions}
                    loading={qLoading}
                    canManage={canManage}
                    onMutate={mutateQuestions}
                    onToast={(msg, v) => showToast(msg, v)}
                  />
                ) : null}

                {tab === "matching" ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">AI Match History</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Candidate PII is redacted automatically before any OpenAI call.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setMatchHubOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59]"
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden />
                        Open Match Hub
                      </button>
                    </div>
                    <SingleMatchHistoryTable
                      runs={(historyData?.runs ?? []) as any[]}
                      loading={historyLoading}
                      migrationRequired={Boolean(historyData?.migration_required)}
                      onRefreshRequested={async () => {
                        await mutateHistory();
                      }}
                      onRecomputeComplete={async () => {
                        await mutateHistory();
                      }}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </section>
        </div>
      </div>
    </AccessGate>
  );
}
