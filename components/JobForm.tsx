"use client";

import React, { useEffect, useRef, useState } from "react";
import { FileUp, Loader2, Sparkles, X } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import ViewportPortal from "@/components/ui/ViewportPortal";
import DispositionReasonModal from "@/components/DispositionReasonModal";
import { jobStatusRequiresDispositionReason } from "@/lib/dispositionRules";
import {
  EMPLOYMENT_TYPES,
  jobStatusOptionsForSelect,
  type JdTemplateItem,
  type JobRow,
} from "@/components/jobs/jobTypes";

type QuestionCategory = "technical" | "scenario" | "behavioral" | "hr";
type InterviewQuestion = {
  id?: number | null;
  localKey: string;
  category: QuestionCategory;
  question: string;
  reference_answer?: string | null;
  sort_order?: number;
};

type Client = { id: number; name: string };

const JOB_DRAFT_KEY = "ats:jobform-draft-v1";
let localKeyCounter = 0;
function nextLocalKey() {
  localKeyCounter += 1;
  return `q-${Date.now()}-${localKeyCounter}`;
}

export default function JobForm({
  open,
  onClose,
  onCreated,
  mode = "create",
  initialJob = null,
  initialTemplate = null,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (job: JobRow, warning?: string) => void;
  mode?: "create" | "edit";
  initialJob?: JobRow | null;
  initialTemplate?: JdTemplateItem | null;
}) {
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [location, setLocation] = useState("");
  const [status, setStatus] = useState<string>("Open");
  const [description, setDescription] = useState("");
  const [vendorId, setVendorId] = useState<string>("");
  const [openPositions, setOpenPositions] = useState("1");
  const [employmentType, setEmploymentType] = useState("Full Time");
  const [experienceRequirement, setExperienceRequirement] = useState("");

  const [clients, setClients] = useState<Client[]>([]);
  const [clientsLoaded, setClientsLoaded] = useState(false);
  const [templates, setTemplates] = useState<JdTemplateItem[]>([]);

  const [questionsLoading, setQuestionsLoading] = useState(false);
  const [questionsLoaded, setQuestionsLoaded] = useState(false);
  const [questionGenerateBusy, setQuestionGenerateBusy] = useState(false);
  const [questionSaveMode, setQuestionSaveMode] = useState<"AI" | "RULE_BASED" | null>(null);
  const [interviewQuestions, setInterviewQuestions] = useState<InterviewQuestion[]>([]);
  const [questionsExpanded, setQuestionsExpanded] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [jobCloseDispositionOpen, setJobCloseDispositionOpen] = useState(false);
  const [draftBanner, setDraftBanner] = useState<{ savedAt: string } | null>(null);
  const [jdImportBusy, setJdImportBusy] = useState(false);
  const jdFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setInlineNotice(null);
    if (mode === "edit" && initialJob) {
      setTitle(initialJob.title || "");
      setCompany(initialJob.company || "");
      setLocation(initialJob.location || "");
      setStatus(initialJob.status || "Open");
      setDescription(initialJob.description || "");
      setVendorId(initialJob.vendor_id ? String(initialJob.vendor_id) : "");
      setOpenPositions(String(initialJob.open_positions ?? 1));
      setEmploymentType(initialJob.employment_type || "Full Time");
      setExperienceRequirement(initialJob.experience_requirement || "");
      setQuestionSaveMode(null);
      setQuestionsLoaded(false);
      setQuestionsExpanded(false);
      return;
    }
    setTitle(initialTemplate?.title || "");
    setCompany(initialTemplate?.department || "");
    setLocation("");
    setStatus(initialTemplate ? "Draft" : "Open");
    setDescription(initialTemplate?.description || "");
    setVendorId("");
    setOpenPositions("1");
    setEmploymentType(initialTemplate?.employment_type || "Full Time");
    setExperienceRequirement(initialTemplate?.experience_requirement || "");
    setQuestionSaveMode(null);
    setInterviewQuestions([]);
    setQuestionsLoaded(true);
    setQuestionsExpanded(false);
  }, [open, mode, initialJob, initialTemplate]);

  useEffect(() => {
    if (!open || mode !== "edit" || !initialJob?.id) return;
    let cancelled = false;
    (async () => {
      setQuestionsLoading(true);
      try {
        const data = await apiFetchJson<{ questions: Array<{ id?: number; category: QuestionCategory; question: string; reference_answer?: string | null; sort_order?: number }> }>(
          `/api/jobs/${initialJob.id}/interview-questions`
        );
        if (!cancelled) {
          const rows = Array.isArray(data?.questions) ? data.questions : [];
          setInterviewQuestions(rows.map((q) => ({ ...q, localKey: q.id ? `db-${q.id}` : nextLocalKey() })));
          setQuestionsLoaded(true);
        }
      } catch {
        if (!cancelled) {
          // Never wipe existing questions on fetch failure
          setQuestionsLoaded(false);
        }
      } finally {
        if (!cancelled) setQuestionsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, mode, initialJob?.id]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    apiFetchJson<Client[]>("/api/clients")
      .then((v) => {
        if (!cancelled) {
          setClients(Array.isArray(v) ? v : []);
          setClientsLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setClientsLoaded(false);
      });
    if (mode === "create") {
      apiFetchJson<{ templates?: JdTemplateItem[] }>("/api/jobs/templates")
        .then((res) => {
          if (!cancelled) setTemplates(Array.isArray(res?.templates) ? res.templates : []);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== "create" || initialTemplate) {
      setDraftBanner(null);
      return;
    }
    try {
      const raw = window.localStorage.getItem(JOB_DRAFT_KEY);
      if (!raw) return setDraftBanner(null);
      const d = JSON.parse(raw) as Record<string, unknown>;
      const hasContent = Boolean(
        (typeof d.title === "string" && d.title.trim()) ||
          (typeof d.company === "string" && d.company.trim()) ||
          (typeof d.description === "string" && d.description.trim())
      );
      setDraftBanner(hasContent ? { savedAt: typeof d.savedAt === "string" ? d.savedAt : "" } : null);
    } catch {
      setDraftBanner(null);
    }
  }, [open, mode, initialTemplate]);

  useEffect(() => {
    if (!open || mode !== "create") return;
    const t = window.setTimeout(() => {
      if (!title.trim() && !company.trim() && !description.trim()) return;
      try {
        window.localStorage.setItem(
          JOB_DRAFT_KEY,
          JSON.stringify({
            title,
            company,
            location,
            description,
            vendorId,
            openPositions,
            employmentType,
            experienceRequirement,
            savedAt: new Date().toISOString(),
          })
        );
      } catch {
        /* ignore */
      }
    }, 900);
    return () => window.clearTimeout(t);
  }, [open, mode, title, company, location, description, vendorId, openPositions, employmentType, experienceRequirement]);

  function applyTemplateById(templateId: string) {
    const tpl = templates.find((t) => String(t.id) === templateId);
    if (!tpl) return;
    setTitle(tpl.title);
    setEmploymentType(tpl.employment_type || "Full Time");
    setExperienceRequirement(tpl.experience_requirement || "");
    setDescription(tpl.description);
    if (tpl.department && !company.trim()) setCompany(tpl.department);
    setInlineNotice(`Loaded template "${tpl.title}". Review company & location before saving.`);
  }

  function restoreJobDraft() {
    try {
      const raw = window.localStorage.getItem(JOB_DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw) as Record<string, string>;
      if (typeof d.title === "string") setTitle(d.title);
      if (typeof d.company === "string") setCompany(d.company);
      if (typeof d.location === "string") setLocation(d.location);
      if (typeof d.description === "string") setDescription(d.description);
      if (typeof d.vendorId === "string") setVendorId(d.vendorId);
      if (typeof d.openPositions === "string") setOpenPositions(d.openPositions);
      if (typeof d.employmentType === "string") setEmploymentType(d.employmentType);
      if (typeof d.experienceRequirement === "string") setExperienceRequirement(d.experienceRequirement);
    } catch {
      /* ignore */
    }
    setDraftBanner(null);
  }

  function discardJobDraft() {
    try {
      window.localStorage.removeItem(JOB_DRAFT_KEY);
    } catch {
      /* ignore */
    }
    setDraftBanner(null);
  }

  async function onJdDocxSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setJdImportBusy(true);
    setFormError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const data = await apiFetchJson<{ text?: string }>("/api/jobs/import-jd-docx", { method: "POST", body: fd });
      if (typeof data?.text === "string") {
        setDescription(data.text);
        setInlineNotice("Description imported from Word. Review before saving.");
      }
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not import this .docx file.");
    } finally {
      setJdImportBusy(false);
    }
  }

  function addQuestion(category: QuestionCategory) {
    setInterviewQuestions((prev) => [
      ...prev,
      { localKey: nextLocalKey(), category, question: "", reference_answer: "", sort_order: prev.length + 1 },
    ]);
  }

  async function generateQuestions() {
    setQuestionGenerateBusy(true);
    setFormError(null);
    try {
      const res = await apiFetchJson<{
        generated_mode: "AI" | "RULE_BASED";
        questions: Array<{ category: QuestionCategory; question: string; reference_answer?: string | null; sort_order?: number }>;
      }>(
        mode === "edit" && initialJob?.id
          ? `/api/jobs/${initialJob.id}/interview-questions`
          : "/api/jobs/interview-questions/generate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, description, employment_type: employmentType }),
        }
      );
      setInterviewQuestions((res.questions || []).map((q) => ({ ...q, localKey: nextLocalKey() })));
      setQuestionsLoaded(true);
      setQuestionSaveMode(res.generated_mode);
      setQuestionsExpanded(true);
      setInlineNotice(`Generated interview questions (${res.generated_mode}).`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to generate questions.");
    } finally {
      setQuestionGenerateBusy(false);
    }
  }

  if (!open) return null;

  async function performSave(dispositionReasonId?: number) {
    setSubmitting(true);
    setFormError(null);
    try {
      const positionsNum = Number(openPositions);
      if (!Number.isInteger(positionsNum) || positionsNum < 1 || positionsNum > 1000) {
        setFormError("Open positions must be a whole number between 1 and 1000.");
        setSubmitting(false);
        return;
      }

      const resolvedVendorId =
        clientsLoaded ? (vendorId ? Number(vendorId) : null) : (mode === "edit" ? initialJob?.vendor_id ?? null : null);

      const endpoint = mode === "edit" && initialJob ? `/api/jobs/${initialJob.id}` : "/api/jobs";
      const method = mode === "edit" ? "PUT" : "POST";
      const payload: Record<string, unknown> = {
        title: title.trim(),
        company: company.trim(),
        location: location.trim(),
        status,
        description: description || null,
        vendor_id: resolvedVendorId,
        open_positions: positionsNum,
        employment_type: employmentType,
        experience_requirement: experienceRequirement.trim() || null,
      };
      if (dispositionReasonId != null) payload.disposition_reason_id = dispositionReasonId;

      const created = await apiFetchJson<JobRow>(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      // Decouple question save so a failed Q save never traps the form and causes duplicate jobs.
      let warning: string | undefined;
      const validQuestions = interviewQuestions
        .map((q) => ({
          id: q.id ?? undefined,
          category: q.category,
          question: String(q.question || "").trim(),
          reference_answer: String(q.reference_answer || "").trim(),
          sort_order: q.sort_order,
        }))
        .filter((q) => q.question.length > 0);

      if ((mode === "edit" && questionsLoaded) || (mode === "create" && validQuestions.length > 0)) {
        try {
          await apiFetchJson(`/api/jobs/${created.id}/interview-questions`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ questions: validQuestions }),
          });
        } catch (qErr) {
          warning = `Job saved, but interview questions could not be saved: ${
            qErr instanceof Error ? qErr.message : "unknown error"
          }.`;
        }
      }

      if (mode === "create") {
        try {
          window.localStorage.removeItem(JOB_DRAFT_KEY);
        } catch {
          /* ignore */
        }
      }

      onCreated(created, warning);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save job.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "edit" && initialJob) {
      const prevSt = String(initialJob.status || "Open").trim().toLowerCase();
      const nextSt = String(status).trim().toLowerCase();
      if (jobStatusRequiresDispositionReason(status) && nextSt !== prevSt) {
        setJobCloseDispositionOpen(true);
        return;
      }
    }
    await performSave();
  }

  const statusChoices =
    mode === "edit" && initialJob
      ? jobStatusOptionsForSelect(initialJob.status)
      : (["Open", "Draft"] as const);

  return (
    <>
      <DispositionReasonModal
        open={jobCloseDispositionOpen}
        reasonSet="job_close"
        title="Job status change"
        description="Moving a job to On Hold, Filled, or Closed requires a reason for the audit log."
        confirmLabel="Save job"
        onClose={() => setJobCloseDispositionOpen(false)}
        onConfirm={async (reasonId) => {
          setJobCloseDispositionOpen(false);
          await performSave(reasonId);
        }}
      />

      <ViewportPortal onClose={onClose} busy={submitting}>
        <div
          className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="job-form-title"
        >
          <button type="button" aria-label="Close dialog" className="absolute inset-0 bg-slate-950/45" data-viewport-close />
          <div className="relative z-10 flex max-h-[min(92vh,calc(100dvh-1rem))] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-4 dark:border-slate-700 dark:bg-slate-800/60">
              <div>
                <h2 id="job-form-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {mode === "edit" ? "Edit Job" : "Add Job"}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {mode === "edit" ? "Update role details and lifecycle status." : "Create a new role in your workspace."}
                </p>
              </div>
              <button
                type="button"
                data-viewport-close
                disabled={submitting}
                className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                {mode === "create" && draftBanner ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/80 px-3.5 py-2.5 text-xs text-[#0d3b38] dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200">
                    <span>
                      Unsaved draft{draftBanner.savedAt ? ` · ${new Date(draftBanner.savedAt).toLocaleString()}` : ""}
                    </span>
                    <div className="flex gap-2">
                      <button type="button" onClick={restoreJobDraft} className="rounded-lg bg-[#0f766e] px-2.5 py-1 font-semibold text-white">
                        Restore
                      </button>
                      <button type="button" onClick={discardJobDraft} className="rounded-lg border border-teal-300 px-2.5 py-1 font-semibold">
                        Discard
                      </button>
                    </div>
                  </div>
                ) : null}

                {mode === "create" && templates.length > 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-800/40">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Start from JD template (optional)
                    </label>
                    <select
                      defaultValue=""
                      onChange={(e) => applyTemplateById(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    >
                      <option value="">Choose a template…</option>
                      {templates.map((t) => (
                        <option key={t.id} value={String(t.id)}>
                          {t.title}
                          {t.employment_type ? ` · ${t.employment_type}` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {formError ? (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300" role="alert">
                    {formError}
                  </div>
                ) : null}
                {inlineNotice ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                    {inlineNotice}
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Job Title *</label>
                    <input
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. Data Engineer (Azure & Databricks)"
                      required
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Company *</label>
                    <input
                      value={company}
                      onChange={(e) => setCompany(e.target.value)}
                      placeholder="Client / legal entity name"
                      required
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Location *</label>
                    <input
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="Bengaluru / Hybrid / Remote"
                      required
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Open Positions</label>
                    <input
                      inputMode="numeric"
                      value={openPositions}
                      onChange={(e) => setOpenPositions(e.target.value.replace(/[^\d]/g, ""))}
                      placeholder="1"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Employment Type</label>
                    <select
                      value={employmentType}
                      onChange={(e) => setEmploymentType(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {EMPLOYMENT_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Client</label>
                    <select
                      value={vendorId}
                      onChange={(e) => setVendorId(e.target.value)}
                      disabled={submitting || !clientsLoaded}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      <option value="">{clientsLoaded ? "None" : "Unavailable (existing preserved)"}</option>
                      {clients.map((v) => (
                        <option key={v.id} value={String(v.id)}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Status</label>
                    <select
                      value={status}
                      onChange={(e) => setStatus(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {statusChoices.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Experience</label>
                    <input
                      value={experienceRequirement}
                      onChange={(e) => setExperienceRequirement(e.target.value)}
                      placeholder="e.g. 3–6 years in data engineering"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Job Description</label>
                      <div>
                        <input
                          ref={jdFileInputRef}
                          type="file"
                          accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                          className="hidden"
                          onChange={onJdDocxSelected}
                          disabled={submitting || jdImportBusy}
                        />
                        <button
                          type="button"
                          onClick={() => jdFileInputRef.current?.click()}
                          disabled={submitting || jdImportBusy}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          <FileUp className="h-3.5 w-3.5" aria-hidden />
                          {jdImportBusy ? "Importing…" : "Import .docx"}
                        </button>
                      </div>
                    </div>
                    <textarea
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Role summary, responsibilities, and must-have qualifications…"
                      className="min-h-[120px] w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                </div>

                {/* Collapsible AI Interview Questions */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-700">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => setQuestionsExpanded((v) => !v)}
                      className="text-left text-xs font-semibold text-slate-800 dark:text-slate-200"
                    >
                      Interview Questions ({interviewQuestions.length})
                      {mode === "edit" && !questionsLoaded && !questionsLoading ? (
                        <span className="ml-2 text-amber-600">· Load failed (existing kept safe)</span>
                      ) : null}
                      {questionSaveMode ? <span className="ml-2 text-[#0f766e]">· {questionSaveMode}</span> : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => void generateQuestions()}
                      disabled={questionGenerateBusy || submitting}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0d3b38] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0f766e] disabled:opacity-50"
                    >
                      {questionGenerateBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Sparkles className="h-3.5 w-3.5" aria-hidden />}
                      {questionGenerateBusy ? "Generating…" : "Generate AI questions"}
                    </button>
                  </div>

                  {questionsExpanded ? (
                    <div className="space-y-3 border-t border-slate-200 p-4 dark:border-slate-700">
                      {questionsLoading ? (
                        <div className="text-xs text-slate-500">Loading questions…</div>
                      ) : (
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {(["technical", "scenario", "behavioral", "hr"] as QuestionCategory[]).map((category) => (
                            <div key={category} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                                  {category}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => addQuestion(category)}
                                  className="text-xs font-semibold text-[#0f766e] hover:underline"
                                >
                                  + Add
                                </button>
                              </div>
                              <div className="mt-2 space-y-2">
                                {interviewQuestions
                                  .map((q, idx) => ({ ...q, idx }))
                                  .filter((q) => q.category === category)
                                  .map((item) => (
                                    <div key={item.localKey} className="flex items-start gap-1.5">
                                      <div className="flex-1 space-y-1.5">
                                        <textarea
                                          value={item.question}
                                          onChange={(e) =>
                                            setInterviewQuestions((prev) =>
                                              prev.map((q, i) => (i === item.idx ? { ...q, question: e.target.value } : q))
                                            )
                                          }
                                          placeholder="Interview question…"
                                          className="min-h-[54px] w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                        />
                                        <textarea
                                          value={String(item.reference_answer || "")}
                                          onChange={(e) =>
                                            setInterviewQuestions((prev) =>
                                              prev.map((q, i) =>
                                                i === item.idx ? { ...q, reference_answer: e.target.value } : q
                                              )
                                            )
                                          }
                                          placeholder="Reference answer points…"
                                          className="min-h-[52px] w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                        />
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => setInterviewQuestions((prev) => prev.filter((_, i) => i !== item.idx))}
                                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                        aria-label="Remove question"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-slate-200 bg-white px-5 py-3 dark:border-slate-700 dark:bg-slate-900">
                <button
                  type="button"
                  data-viewport-close
                  disabled={submitting}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                  {submitting ? (mode === "edit" ? "Saving…" : "Creating…") : mode === "edit" ? "Save Changes" : "Create Job"}
                </button>
              </div>
            </form>
          </div>
        </div>
      </ViewportPortal>
    </>
  );
}
