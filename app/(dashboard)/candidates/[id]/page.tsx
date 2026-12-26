"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { appConfirm, appPrompt } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import {
  ArrowLeft,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Linkedin,
  Lock,
  Mail,
  Pencil,
  Phone,
  Plus,
  ShieldAlert,
  Trash2,
  Video,
} from "lucide-react";
import { listReturnHref } from "@/lib/useListSearchParam";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import CandidateForm from "@/components/CandidateForm";
import ResumePreview from "@/components/candidate/ResumePreview";
import NotesSection from "@/components/candidate/NotesSection";
import Timeline from "@/components/candidate/Timeline";
import CandidateInterviewsTab from "@/components/candidate/CandidateInterviewsTab";
import CandidateScreeningFeedbackTab from "@/components/candidate/CandidateScreeningFeedbackTab";
import CandidateAiAnalysisTab from "@/components/candidate/CandidateAiAnalysisTab";
import CandidateSimilarJobsTab from "@/components/candidate/CandidateSimilarJobsTab";
import CandidateOnboardingTab from "@/components/candidate/CandidateOnboardingTab";
import CandidateOffersTab from "@/components/candidate/CandidateOffersTab";
import CandidateWhatsAppTab from "@/components/candidate/CandidateWhatsAppTab";
import AddToJobModal from "@/components/candidates/AddToJobModal";
import Toast, { type ToastTone } from "@/components/Toast";
import ViewportPortal from "@/components/ui/ViewportPortal";
import {
  PROFILE_TABS,
  formatApplicationStageLabel,
  formatINR,
  formatShortDate,
  stageBadgeClass,
  type AiResumeAnalysis,
  type CandidateProfileResponse,
  type ProfileTabId,
} from "@/components/candidate/profileTypes";

type JobOption = { id: number; title: string; company?: string | null };

function toNullableNumber(val: number | string | null | undefined): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : Number(String(val).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

function CandidateProfilePageContent() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();

  const returnToParam = searchParams.get("returnTo");
  const backToCandidates = listReturnHref("/candidates", returnToParam);
  const candidateId = Number(params?.id);
  const isValidId = useMemo(() => Number.isFinite(candidateId) && candidateId > 0, [candidateId]);

  const scopeQs = useMemo(() => {
    const app = searchParams.get("application") ?? searchParams.get("app");
    const jobId = searchParams.get("job_id");
    if (app != null && /^\d+$/.test(app.trim())) return `?application=${encodeURIComponent(app.trim())}`;
    if (jobId != null && /^\d+$/.test(jobId.trim())) return `?job_id=${encodeURIComponent(jobId.trim())}`;
    return "";
  }, [searchParams]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CandidateProfileResponse | null>(null);
  const [tab, setTab] = useState<ProfileTabId>(() => {
    const requested = searchParams.get("tab");
    return PROFILE_TABS.some((t) => t.id === requested) ? (requested as ProfileTabId) : "overview";
  });

  const [meLoaded, setMeLoaded] = useState(false);
  const [meCanManage, setMeCanManage] = useState(false);
  const [canAddToJob, setCanAddToJob] = useState(false);

  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [addToJobOpen, setAddToJobOpen] = useState(false);
  const [complianceOpen, setComplianceOpen] = useState(false);
  const [gdprBusy, setGdprBusy] = useState(false);

  const [resumeUploadBusy, setResumeUploadBusy] = useState(false);
  const [resumeUploadMessage, setResumeUploadMessage] = useState<string | null>(null);
  const [resumeUploadError, setResumeUploadError] = useState<string | null>(null);

  const [analyzingResume, setAnalyzingResume] = useState(false);
  const [aiAnalysisData, setAiAnalysisData] = useState<AiResumeAnalysis | null>(null);
  const [aiAnalysisError, setAiAnalysisError] = useState<string | null>(null);

  const [toast, setToast] = useState<{ message: string; variant: ToastTone } | null>(null);

  const { data: jobs = [] } = useSWR<JobOption[]>(canAddToJob ? "/api/jobs" : null, dashboardFetcher, {
    revalidateOnFocus: false,
  });

  const loadProfile = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!isValidId) {
        setError("Invalid candidate id");
        setLoading(false);
        return;
      }
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const res = await apiFetchJson<CandidateProfileResponse>(`/api/candidates/${candidateId}${scopeQs}`);
        setData(res);
        setAiAnalysisData(res.candidate?.ai_resume_analysis ?? null);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Failed to load candidate profile");
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [candidateId, isValidId, scopeQs]
  );

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    let alive = true;
    apiFetchJson<{ user?: { role?: string }; permissions?: Record<string, boolean> }>("/api/auth/me")
      .then((me) => {
        if (!alive) return;
        const role = (me.user?.role || "").toLowerCase();
        const isAdminRole = role === "admin" || role === "workspace_owner" || role === "owner";
        setMeCanManage(isAdminRole || me.permissions?.["candidates.manage"] === true);
        setCanAddToJob(isAdminRole || me.permissions?.["pipeline.manage"] === true);
        setMeLoaded(true);
      })
      .catch(() => {
        if (!alive) return;
        setMeCanManage(false);
        setCanAddToJob(false);
        setMeLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const showToast = useCallback((message: string, variant: ToastTone = "success") => {
    setToast({ message, variant });
  }, []);

  const copyText = useCallback(
    async (value: string, label: string) => {
      try {
        await navigator.clipboard.writeText(value);
        showToast(`${label} copied`, "success");
      } catch {
        showToast(`Could not copy ${label.toLowerCase()}`, "error");
      }
    },
    [showToast]
  );

  const selectApplication = useCallback(
    (appId: number) => {
      const next = new URLSearchParams(searchParams.toString());
      next.delete("app");
      next.delete("job_id");
      next.set("application", String(appId));
      router.replace(`/candidates/${candidateId}?${next.toString()}`, { scroll: false });
    },
    [candidateId, router, searchParams]
  );

  const uploadResumeFile = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setResumeUploadBusy(true);
      setResumeUploadError(null);
      setResumeUploadMessage(null);
      try {
        const fd = new FormData();
        fd.append("resume_file", file);
        const updated = await apiFetchJson<{ resume_url: string | null }>(`/api/candidates/${candidateId}/resume`, {
          method: "POST",
          body: fd,
        });
        setData((current) =>
          current
            ? {
                ...current,
                candidate: {
                  ...current.candidate,
                  resume_url: updated.resume_url ?? null,
                  ai_resume_analysis: null,
                },
              }
            : current
        );
        // Clear stale AI analysis immediately when resume is replaced
        setAiAnalysisData(null);
        setAiAnalysisError(null);
        setResumeUploadMessage("Resume updated successfully. Previous AI analysis cleared.");
        showToast("Resume updated", "success");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to upload resume";
        setResumeUploadError(msg);
        showToast(msg, "error");
      } finally {
        setResumeUploadBusy(false);
      }
    },
    [candidateId, showToast]
  );

  const runAiAnalysis = useCallback(async () => {
    setAnalyzingResume(true);
    setAiAnalysisError(null);
    try {
      const res = await apiFetchJson<{ analysis?: AiResumeAnalysis }>(`/api/candidates/${candidateId}/ai-analysis`, {
        method: "POST",
      });
      if (res.analysis) {
        setAiAnalysisData(res.analysis);
        setData((current) =>
          current
            ? { ...current, candidate: { ...current.candidate, ai_resume_analysis: res.analysis ?? null } }
            : current
        );
        showToast("AI analysis completed (PII redacted)", "success");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to analyze resume";
      setAiAnalysisError(msg);
      showToast(msg, "error");
    } finally {
      setAnalyzingResume(false);
    }
  }, [candidateId, showToast]);

  const exportGdprJson = useCallback(async () => {
    setGdprBusy(true);
    try {
      const payload = await apiFetchJson<Record<string, unknown>>(`/api/candidates/${candidateId}/gdpr`);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `candidate-${candidateId}-export.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("Candidate GDPR export downloaded", "success");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to export candidate data", "error");
    } finally {
      setGdprBusy(false);
    }
  }, [candidateId, showToast]);

  const eraseCandidate = useCallback(async () => {
    if (!(await appConfirm("This permanently deletes this candidate and their applications. Continue?", { destructive: true, confirmLabel: "Continue" }))) return;
    const typed = await appPrompt("Type ERASE to confirm permanent deletion.", "", { title: "Confirm permanent deletion", confirmLabel: "Erase", destructive: true });
    if (typed !== "ERASE") return;
    setGdprBusy(true);
    try {
      await apiFetchJson(`/api/candidates/${candidateId}/gdpr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "ERASE" }),
      });
      showToast("Candidate permanently erased", "success");
      router.push("/candidates");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to erase candidate", "error");
    } finally {
      setGdprBusy(false);
    }
  }, [candidateId, router, showToast]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-5 w-40 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
        <div className="h-36 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900" />
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-4" />
          <div className="h-96 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-8" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="text-base font-semibold text-slate-900 dark:text-slate-100">Unable to load profile</div>
        <div className="mt-1 text-sm text-rose-600 dark:text-rose-400">{error || "Unknown error"}</div>
        <Link
          href={backToCandidates}
          className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to Candidates
        </Link>
      </div>
    );
  }

  const c = data.candidate;
  const applications = data.applications ?? [];
  const canManageCandidate = meLoaded && meCanManage && c.can_edit !== false;
  const isReadOnlyLocked = meLoaded && c.can_edit === false;

  const activeApp =
    (c.latest_application_id != null ? applications.find((a) => a.id === c.latest_application_id) : null) ??
    applications[0] ??
    null;

  const skillsList = (c.skills || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const domainTags = Array.isArray(c.domain_tags) ? c.domain_tags.filter(Boolean) : [];
  const interviewCount = applications.filter(
    (app) => app.stage === "Interview" || Boolean(app.interview_datetime) || Boolean(app.meet_link)
  ).length;
  const onboardingPackets = data.onboarding_packets ?? [];
  const notesCount = data.notes.length + data.timeline.length;

  const editableCandidate = {
    id: c.id,
    full_name: c.name,
    email: c.email ?? "",
    phone: c.phone,
    linkedin_url: c.linkedin_url,
    website_url: c.website_url,
    location: c.location,
    resume_url: c.resume_url,
    skills: c.skills,
    current_salary: toNullableNumber(c.current_salary),
    expected_salary: toNullableNumber(c.expected_salary),
    notice_period: c.notice_period,
  };

  return (
    <div className="space-y-4">
      {toast ? (
        <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} />
      ) : null}

      {editProfileOpen ? (
        <ViewportPortal onClose={() => setEditProfileOpen(false)}>
          <div
            className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-start justify-center overflow-y-auto bg-slate-950/60 p-4 backdrop-blur-[2px] md:items-center md:p-6"
            role="dialog"
            aria-modal="true"
            aria-label="Edit Candidate Profile"
            onClick={(e) => {
              if (e.target === e.currentTarget) setEditProfileOpen(false);
            }}
          >
            <div className="my-auto w-full max-w-3xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
              <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-4 dark:border-slate-700 dark:bg-slate-900">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Edit Candidate Profile</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Update profile details without leaving this page.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditProfileOpen(false)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Close
                </button>
              </div>
              <div className="max-h-[78vh] overflow-y-auto bg-white p-5 dark:bg-slate-900 sm:p-6">
                <CandidateForm
                  mode="edit"
                  initialCandidate={editableCandidate}
                  onCancel={() => setEditProfileOpen(false)}
                  onCreated={() => {
                    setEditProfileOpen(false);
                    showToast("Profile updated", "success");
                    void loadProfile({ silent: true });
                  }}
                />
              </div>
            </div>
          </div>
        </ViewportPortal>
      ) : null}

      <AddToJobModal
        open={addToJobOpen}
        candidateIds={[c.id]}
        candidateLabel={c.name}
        jobs={jobs}
        onClose={() => setAddToJobOpen(false)}
        onDone={({ created, skipped, jobTitle }) => {
          const msg =
            created > 0
              ? `Added ${c.name} to ${jobTitle}`
              : skipped > 0
                ? `${c.name} is already applied to ${jobTitle}`
                : `Updated application for ${jobTitle}`;
          showToast(msg, created > 0 ? "success" : "partial");
          void loadProfile({ silent: true });
        }}
      />

      {/* Top breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={backToCandidates}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 transition hover:text-[#0f766e] dark:text-slate-400 dark:hover:text-teal-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          Back to Candidates
        </Link>
        {isReadOnlyLocked ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300">
            <Lock className="h-3 w-3" aria-hidden />
            Read-only (outside your scope)
          </span>
        ) : null}
      </div>

      {/* Unified Hero Header Card */}
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">{c.name}</h1>
                <span
                  className={[
                    "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold",
                    c.status === "Placed"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                      : "border-teal-200 bg-teal-50 text-[#0f766e] dark:border-teal-800/60 dark:bg-teal-950/40 dark:text-teal-300",
                  ].join(" ")}
                >
                  {c.status}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                {[c.job_title, c.location].filter(Boolean).join(" · ") || "Role & location not set"}
              </p>
            </div>

            {/* Inline contact meta */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300">
              {c.phone ? (
                <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1.5 hover:text-[#0f766e]">
                  <Phone className="h-3.5 w-3.5 opacity-65" aria-hidden />
                  <span>{c.phone}</span>
                </a>
              ) : null}
              {c.email ? (
                <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1.5 hover:text-[#0f766e]">
                  <Mail className="h-3.5 w-3.5 opacity-65" aria-hidden />
                  <span className="truncate">{c.email}</span>
                </a>
              ) : null}
              {c.linkedin_url ? (
                <a
                  href={c.linkedin_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-[#0f766e]"
                >
                  <Linkedin className="h-3.5 w-3.5 opacity-65" aria-hidden />
                  <span>LinkedIn</span>
                </a>
              ) : null}
              {c.website_url ? (
                <a
                  href={c.website_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-[#0f766e]"
                >
                  <Globe className="h-3.5 w-3.5 opacity-65" aria-hidden />
                  <span>Website</span>
                </a>
              ) : null}
            </div>

            {/* Quick action bar */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {c.phone ? (
                <a
                  href={`tel:${c.phone}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Phone className="h-3.5 w-3.5" aria-hidden />
                  Call
                </a>
              ) : null}
              {c.phone ? (
                <button
                  type="button"
                  onClick={() => void copyText(c.phone || "", "Phone number")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                  Copy phone
                </button>
              ) : null}
              {c.email ? (
                <button
                  type="button"
                  onClick={() => void copyText(c.email || "", "Email")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                  Copy email
                </button>
              ) : null}
              {canAddToJob ? (
                <button
                  type="button"
                  onClick={() => setAddToJobOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0d5f59]"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  Add to job
                </button>
              ) : null}
              {canManageCandidate ? (
                <button
                  type="button"
                  onClick={() => setEditProfileOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden />
                  Edit profile
                </button>
              ) : null}
            </div>
          </div>

          {/* Right KPI tiles */}
          <div className="grid shrink-0 grid-cols-1 gap-2.5 sm:grid-cols-3 lg:w-[460px]">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-slate-700 dark:bg-slate-800/50">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Current Salary
              </div>
              <div className="mt-1 text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {formatINR(c.current_salary)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-slate-700 dark:bg-slate-800/50">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Expected Salary
              </div>
              <div className="mt-1 text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {formatINR(c.expected_salary)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-slate-700 dark:bg-slate-800/50">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Notice Period
              </div>
              <div className="mt-1 text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {c.notice_period?.trim() || "—"}
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Main 2-column workspace */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
        {/* Sticky left sidebar */}
        <aside className="space-y-4 lg:sticky lg:top-20 lg:col-span-4">
          {/* Applications Switcher Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Applications{" "}
                <span className="font-normal text-slate-500 dark:text-slate-400">({applications.length})</span>
              </h2>
            </div>

            {applications.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Not linked to any job opening yet.
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {applications.map((app) => {
                  const isActive = activeApp?.id === app.id;
                  return (
                    <li key={app.id}>
                      <button
                        type="button"
                        onClick={() => selectApplication(app.id)}
                        className={[
                          "w-full rounded-xl border px-3 py-2.5 text-left transition",
                          isActive
                            ? "border-l-[3px] border-teal-200 border-l-[#0f766e] bg-teal-50/70 dark:border-teal-800/60 dark:border-l-teal-400 dark:bg-teal-950/30"
                            : "border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800/60",
                        ].join(" ")}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {[app.job_title || `Job #${app.job_id}`, app.job_company].filter(Boolean).join(" · ")}
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                              <span className="truncate">
                                Owner: {app.assigned_recruiter_name || "Unassigned"}
                              </span>
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${stageBadgeClass(
                              app.stage
                            )}`}
                          >
                            {formatApplicationStageLabel(app)}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center justify-end">
                          <Link
                            href={`/pipeline?application=${app.id}`}
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
                          >
                            Pipeline
                            <ExternalLink className="h-2.5 w-2.5" aria-hidden />
                          </Link>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {canAddToJob ? (
              <button
                type="button"
                onClick={() => setAddToJobOpen(true)}
                className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
                Add to another job
              </button>
            ) : null}
          </div>

          {/* Tags & Details Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Tags &amp; Details</h2>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                {c.status}
              </span>
              {c.stage ? (
                <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${stageBadgeClass(c.stage)}`}>
                  {c.stage}
                </span>
              ) : null}
              {domainTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {tag}
                </span>
              ))}
            </div>

            <dl className="mt-3 space-y-1.5 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400">Source</dt>
                <dd className="font-medium text-slate-800 dark:text-slate-200">{c.source || "UI"}</dd>
              </div>
              {c.created_at ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400">Added</dt>
                  <dd className="font-medium text-slate-800 dark:text-slate-200">
                    {formatShortDate(c.created_at)}
                  </dd>
                </div>
              ) : null}
              {c.location ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400">Location</dt>
                  <dd className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                    <span>{c.location}</span>
                    {c.location_source === "manual" ? (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                        Manual
                      </span>
                    ) : null}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>

          {/* Collapsed Privacy & Compliance Accordion (manage permission only) */}
          {canManageCandidate ? (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setComplianceOpen((v) => !v)}
                aria-expanded={complianceOpen}
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50/70 dark:text-slate-300 dark:hover:bg-slate-800/40"
              >
                <span className="inline-flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                  Privacy &amp; Compliance (Export / Erase)
                </span>
                <ChevronDown
                  className={["h-4 w-4 text-slate-400 transition", complianceOpen ? "rotate-180" : ""].join(" ")}
                  aria-hidden
                />
              </button>

              {complianceOpen ? (
                <div className="space-y-3 border-t border-slate-100 px-4 py-3 dark:border-slate-800">
                  <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Download a full JSON portability archive or permanently erase this candidate and linked applications.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={gdprBusy}
                      onClick={() => void exportGdprJson()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden />
                      {gdprBusy ? "Working…" : "Download JSON export"}
                    </button>
                    <button
                      type="button"
                      disabled={gdprBusy}
                      onClick={() => void eraseCandidate()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      Erase candidate
                    </button>
                  </div>
                  <div className="flex items-start gap-1.5 text-[10px] text-amber-700 dark:text-amber-400">
                    <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                    <span>Erasure cannot be undone and cancels any linked Google Meet invites.</span>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </aside>

        {/* Right tab workspace */}
        <section className="min-w-0 lg:col-span-8">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
            {/* Underline Tab Bar */}
            <div
              role="tablist"
              aria-label="Candidate profile sections"
              className="flex gap-1 overflow-x-auto border-b border-slate-200 px-4 pt-1 dark:border-slate-700"
            >
              {PROFILE_TABS.map((t) => {
                const isActive = tab === t.id;
                const badge =
                  t.id === "interviews" && interviewCount > 0
                    ? interviewCount
                    : t.id === "notes_activity" && notesCount > 0
                      ? notesCount
                      : t.id === "onboarding" && onboardingPackets.length > 0
                        ? onboardingPackets.length
                        : null;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setTab(t.id)}
                    className={[
                      "relative shrink-0 whitespace-nowrap border-b-2 px-3 py-3 text-xs font-semibold transition",
                      isActive
                        ? "border-[#0f766e] text-[#0f766e] dark:border-teal-400 dark:text-teal-400"
                        : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200",
                    ].join(" ")}
                  >
                    {t.label}
                    {badge !== null ? (
                      <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="p-5">
              {tab === "overview" ? (
                <div className="space-y-5">
                  <ResumePreview
                    resumeUrl={c.resume_url}
                    canReplace={canManageCandidate}
                    uploading={resumeUploadBusy}
                    onReplace={uploadResumeFile}
                    uploadMessage={resumeUploadMessage}
                    uploadError={resumeUploadError}
                  />

                  <div className="border-t border-slate-100 pt-4 dark:border-slate-800">
                    <h3 className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">Skills</h3>
                    {skillsList.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {skillsList.map((skill) => (
                          <span
                            key={skill}
                            className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500 dark:text-slate-400">No skills listed yet.</p>
                    )}
                  </div>

                  {activeApp ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-xs dark:border-slate-700 dark:bg-slate-950/30">
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Selected Application Context
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {activeApp.job_title || `Job #${activeApp.job_id}`}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${stageBadgeClass(
                              activeApp.stage
                            )}`}
                          >
                            {formatApplicationStageLabel(activeApp)}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {activeApp.meet_link ? (
                          <a
                            href={activeApp.meet_link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg bg-[#0f766e] px-2.5 py-1.5 font-semibold text-white hover:bg-[#0d5f59]"
                          >
                            <Video className="h-3.5 w-3.5" aria-hidden />
                            Join Meet
                          </a>
                        ) : null}
                        <Link
                          href={`/pipeline?application=${activeApp.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          Open in Pipeline
                          <ExternalLink className="h-3 w-3" aria-hidden />
                        </Link>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {tab === "notes_activity" ? (
                <div className="grid gap-6 md:grid-cols-2">
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Recruiter Notes ({data.notes.length})
                    </h3>
                    <NotesSection key={c.id} candidateId={c.id} initialNotes={data.notes} density="comfortable" />
                  </div>
                  <div id="candidate-activity">
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Activity Timeline ({data.timeline.length})
                    </h3>
                    <Timeline items={data.timeline} density="comfortable" />
                  </div>
                </div>
              ) : null}

              {tab === "interviews" ? (
                <CandidateInterviewsTab
                  applications={applications}
                  canAddToJob={canAddToJob}
                  onAddToJob={() => setAddToJobOpen(true)}
                />
              ) : null}

              {tab === "screening_feedback" ? (
                <CandidateScreeningFeedbackTab
                  screeningEvaluation={data.screeningEvaluation}
                  interviewRubricFeedback={data.interviewRubricFeedback}
                  dispositionFeedback={data.dispositionFeedback}
                />
              ) : null}

              {tab === "similar" ? (
                <CandidateSimilarJobsTab
                  matches={data.similarJobMatches ?? []}
                  canAddToJob={canAddToJob}
                  onAddToJob={() => setAddToJobOpen(true)}
                />
              ) : null}

              {tab === "ai_analysis" ? (
                <CandidateAiAnalysisTab
                  analysis={aiAnalysisData}
                  analyzing={analyzingResume}
                  canAnalyze={canManageCandidate}
                  error={aiAnalysisError}
                  onRunAnalysis={() => void runAiAnalysis()}
                />
              ) : null}

              {tab === "offers" ? (
                <CandidateOffersTab
                  candidateId={c.id}
                  applicationId={c.latest_application_id ?? null}
                  jobTitle={c.job_title}
                  canManage={canManageCandidate}
                />
              ) : null}

              {tab === "onboarding" ? <CandidateOnboardingTab packets={onboardingPackets} /> : null}
              {tab === "whatsapp" ? (
                <CandidateWhatsAppTab
                  candidateId={c.id}
                  candidateName={c.name}
                  jobTitle={c.job_title}
                  applicationId={c.latest_application_id ?? null}
                  canManage={canManageCandidate}
                />
              ) : null}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export default function CandidateProfilePage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <div className="h-36 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900" />
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-4" />
            <div className="h-96 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:col-span-8" />
          </div>
        </div>
      }
    >
      <CandidateProfilePageContent />
    </Suspense>
  );
}
