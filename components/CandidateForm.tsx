"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, FileUp, Loader2, RefreshCw } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { normalizeResumeLink } from "@/lib/resumeLink";
import { UI } from "@/lib/ui";
import Toast from "@/components/Toast";

type Candidate = {
  id: number;
  full_name: string;
  email: string;
  phone?: string | null;
  linkedin_url?: string | null;
  website_url?: string | null;
  location?: string | null;
  resume_url?: string | null;
  skills?: string | null;
  current_salary?: number | null;
  expected_salary?: number | null;
  notice_period?: string | null;
};

type Client = { id: number; name: string };
type Job = { id: number; title: string; company?: string | null; vendor_id?: number | null };

const CANDIDATE_DRAFT_KEY = "ats:candidateform-draft-v1";

const NOTICE_OPTIONS = ["", "Immediate", "15 Days", "30 Days", "45 Days", "60 Days", "90 Days", "Custom"] as const;

const INDIA_CITY_ALIASES = [
  "ahmedabad", "bangalore", "bengaluru", "bombay", "calcutta", "chandigarh", "chennai",
  "coimbatore", "cochin", "delhi", "greater noida", "gurgaon", "gurugram", "hyderabad",
  "indore", "jaipur", "kochi", "kolkata", "lucknow", "madras", "mumbai", "mysore",
  "mysuru", "navi mumbai", "new delhi", "noida", "poona", "pune", "secunderabad",
  "thiruvananthapuram", "trivandrum", "visakhapatnam", "vizag",
];

function sanitizeLocationForForm(value: string | null | undefined) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const normalized = raw.toLowerCase().replace(/[^a-z0-9, ]+/g, " ").replace(/\s+/g, " ").trim();
  if (/\b(from multiple data sources|years? of experience|requirements?|power bi|sql server|qlik|data modelling|data visualization|etl|developer|engineer|skills?)\b/i.test(normalized)) {
    return "";
  }
  if (/^[a-z\s]{25,}$/.test(normalized) && !normalized.includes(",")) return "";
  if (INDIA_CITY_ALIASES.some((city) => normalized.includes(city))) return raw;
  if (/^(remote|hybrid|onsite)$/i.test(raw)) return raw;
  if (raw.includes(",") && raw.split(",").every((part) => part.trim().length > 1 && part.trim().length <= 30)) return raw;
  return "";
}

export default function CandidateForm({
  onCreated,
  initialCandidate,
  mode = "create",
  onCancel,
}: {
  onCreated: (candidate: Candidate) => void;
  initialCandidate?: Candidate | null;
  mode?: "create" | "edit";
  onCancel?: () => void;
}) {
  const isEdit = mode === "edit" && Boolean(initialCandidate?.id);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [location, setLocation] = useState("");
  const [resumeUrl, setResumeUrl] = useState<string | null>(null);
  const [resumeText, setResumeText] = useState<string | null>(null);
  const [skillsText, setSkillsText] = useState("");
  const [currentSalary, setCurrentSalary] = useState("");
  const [expectedSalary, setExpectedSalary] = useState("");
  const [noticePreset, setNoticePreset] = useState("");
  const [noticeCustom, setNoticeCustom] = useState("");
  const [clients, setClients] = useState<Client[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState("");
  const [selectedJobId, setSelectedJobId] = useState("");
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<{ message: string; variant: "success" | "partial" | "error"; requestId?: string } | null>(null);
  const [duplicateInfo, setDuplicateInfo] = useState<{ message: string; candidateId: number | null } | null>(null);
  const [draftBanner, setDraftBanner] = useState<{ savedAt: string } | null>(null);

  useEffect(() => {
    if (!initialCandidate) return;
    setFullName(initialCandidate.full_name ?? "");
    setEmail(initialCandidate.email ?? "");
    setPhone(initialCandidate.phone ?? "");
    setLinkedinUrl(initialCandidate.linkedin_url ?? "");
    setWebsiteUrl(initialCandidate.website_url ?? "");
    setLocation(initialCandidate.location ?? "");
    setResumeUrl(initialCandidate.resume_url ?? null);
    setResumeText(null);
    setSkillsText(initialCandidate.skills ?? "");
    setCurrentSalary(
      initialCandidate.current_salary == null ? "" : String(initialCandidate.current_salary)
    );
    setExpectedSalary(
      initialCandidate.expected_salary == null ? "" : String(initialCandidate.expected_salary)
    );
    const np = (initialCandidate.notice_period || "").trim();
    if (!np) {
      setNoticePreset("");
      setNoticeCustom("");
    } else if (["Immediate", "15 Days", "30 Days", "45 Days", "60 Days", "90 Days"].includes(np)) {
      setNoticePreset(np);
      setNoticeCustom("");
    } else {
      setNoticePreset("Custom");
      setNoticeCustom(np);
    }
  }, [initialCandidate]);

  useEffect(() => {
    if (isEdit) return;
    let cancelled = false;
    Promise.all([
      apiFetchJson<Client[]>("/api/clients").catch(() => []),
      apiFetchJson<Job[]>("/api/jobs").catch(() => []),
    ]).then(([c, j]) => {
      if (cancelled) return;
      setClients(Array.isArray(c) ? c : []);
      setJobs(Array.isArray(j) ? j : []);
    });
    return () => {
      cancelled = true;
    };
  }, [isEdit]);

  const filteredJobs = useMemo(() => {
    if (!selectedVendorId) return jobs;
    const vid = Number(selectedVendorId);
    return Number.isFinite(vid) ? jobs.filter((j) => (j.vendor_id ?? null) === vid) : jobs;
  }, [jobs, selectedVendorId]);

  useEffect(() => {
    if (isEdit) {
      setDraftBanner(null);
      return;
    }
    try {
      const raw = window.localStorage.getItem(CANDIDATE_DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw) as Record<string, unknown>;
      const hasContent =
        (typeof d.fullName === "string" && d.fullName.trim()) ||
        (typeof d.email === "string" && d.email.trim());
      if (hasContent) setDraftBanner({ savedAt: typeof d.savedAt === "string" ? d.savedAt : "" });
    } catch {
      /* ignore */
    }
  }, [isEdit]);

  useEffect(() => {
    if (isEdit) return;
    const t = window.setTimeout(() => {
      if (!fullName.trim() && !email.trim() && !phone.trim() && !location.trim()) return;
      try {
        window.localStorage.setItem(
          CANDIDATE_DRAFT_KEY,
          JSON.stringify({
            fullName, email, phone, linkedinUrl, websiteUrl, location,
            skillsText, currentSalary, expectedSalary, noticePreset, noticeCustom,
            selectedVendorId, selectedJobId, savedAt: new Date().toISOString(),
          })
        );
      } catch {
        /* ignore */
      }
    }, 900);
    return () => window.clearTimeout(t);
  }, [isEdit, fullName, email, phone, linkedinUrl, websiteUrl, location, skillsText, currentSalary, expectedSalary, noticePreset, noticeCustom, selectedVendorId, selectedJobId]);

  function restoreDraft() {
    try {
      const raw = window.localStorage.getItem(CANDIDATE_DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw) as Record<string, unknown>;
      if (typeof d.fullName === "string") setFullName(d.fullName);
      if (typeof d.email === "string") setEmail(d.email);
      if (typeof d.phone === "string") setPhone(d.phone);
      if (typeof d.linkedinUrl === "string") setLinkedinUrl(d.linkedinUrl);
      if (typeof d.websiteUrl === "string") setWebsiteUrl(d.websiteUrl);
      if (typeof d.location === "string") setLocation(d.location);
      if (typeof d.skillsText === "string") setSkillsText(d.skillsText);
      else if (Array.isArray(d.skills)) setSkillsText(d.skills.filter((x): x is string => typeof x === "string").join(", "));
      if (typeof d.currentSalary === "string") setCurrentSalary(d.currentSalary);
      if (typeof d.expectedSalary === "string") setExpectedSalary(d.expectedSalary);
      if (typeof d.noticePreset === "string") setNoticePreset(d.noticePreset);
      if (typeof d.noticeCustom === "string") setNoticeCustom(d.noticeCustom);
      if (typeof d.selectedVendorId === "string") setSelectedVendorId(d.selectedVendorId);
      if (typeof d.selectedJobId === "string") setSelectedJobId(d.selectedJobId);
    } catch {
      /* ignore */
    }
    setDraftBanner(null);
  }

  function clearDraft() {
    try {
      window.localStorage.removeItem(CANDIDATE_DRAFT_KEY);
    } catch {
      /* ignore */
    }
    setDraftBanner(null);
  }

  async function parseSelectedFile(file: File) {
    setParsing(true);
    setToast(null);
    setDuplicateInfo(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const parsed = await apiFetchJson<{
        full_name: string | null;
        email: string | null;
        phone: string | null;
        location: string | null;
        linkedin_url: string | null;
        resume_url?: string | null;
        resume_text?: string | null;
        skills?: string | null;
      }>("/api/resume/parse", { method: "POST", body: fd });

      if (parsed.full_name) setFullName(parsed.full_name);
      if (parsed.email) setEmail(parsed.email);
      if (parsed.phone) setPhone(parsed.phone);
      const loc = sanitizeLocationForForm(parsed.location);
      if (loc) setLocation(loc);
      if (parsed.linkedin_url) setLinkedinUrl(parsed.linkedin_url);
      if (parsed.resume_url) setResumeUrl(parsed.resume_url);
      if (typeof parsed.resume_text === "string" && parsed.resume_text.trim()) {
        setResumeText(parsed.resume_text);
      }
      if (parsed.skills) {
        const merged = Array.from(
          new Set(
            [...skillsText.split(","), ...parsed.skills.split(",")]
              .map((s) => s.trim())
              .filter(Boolean)
          )
        );
        setSkillsText(merged.join(", "));
      }
      setToast({ message: "Resume auto-filled — review fields below before saving.", variant: "success" });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not parse resume automatically.";
      const rid = err instanceof ApiError ? err.requestId : undefined;
      setToast({ message: msg, variant: "error", requestId: rid });
    } finally {
      setParsing(false);
    }
  }

  function handleFileChange(file: File | null) {
    setResumeFile(file);
    if (file) void parseSelectedFile(file);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setToast(null);
    setDuplicateInfo(null);
    try {
      const fd = new FormData();
      if (isEdit && initialCandidate) fd.append("id", String(initialCandidate.id));
      fd.append("full_name", fullName.trim());
      fd.append("email", email.trim());
      if (phone.trim()) fd.append("phone", phone.trim());
      if (linkedinUrl.trim()) fd.append("linkedin_url", linkedinUrl.trim());
      if (websiteUrl.trim()) fd.append("website_url", websiteUrl.trim());
      if (location.trim()) fd.append("location", location.trim());
      if (resumeUrl) fd.append("resume_url", resumeUrl);
      if (resumeText) fd.append("resume_text", resumeText);
      if (skillsText.trim()) fd.append("skills", skillsText.trim());
      if (currentSalary.trim()) fd.append("current_salary", currentSalary.trim().replace(/,/g, ""));
      if (expectedSalary.trim()) fd.append("expected_salary", expectedSalary.trim().replace(/,/g, ""));
      const finalNotice = noticePreset === "Custom" ? noticeCustom.trim() : noticePreset;
      if (finalNotice) fd.append("notice_period", finalNotice);
      if (resumeFile) fd.append("resume_file", resumeFile);

      const saved = await apiFetchJson<Candidate>("/api/candidates", {
        method: isEdit ? "PUT" : "POST",
        body: fd,
      });

      // Notify parent immediately and reset draft so a failed job link never traps the form.
      let linkWarning: string | null = null;
      if (!isEdit && selectedJobId) {
        try {
          await apiFetchJson("/api/applications", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              candidate_id: saved.id,
              job_id: Number(selectedJobId),
              stage: "Applied",
            }),
          });
        } catch (linkErr: unknown) {
          linkWarning =
            linkErr instanceof Error
              ? linkErr.message
              : "Could not link candidate to the selected job.";
        }
      }

      if (!isEdit) {
        clearDraft();
        setFullName("");
        setEmail("");
        setPhone("");
        setLinkedinUrl("");
        setWebsiteUrl("");
        setLocation("");
        setResumeUrl(null);
        setResumeText(null);
        setResumeFile(null);
        setSkillsText("");
        setCurrentSalary("");
        setExpectedSalary("");
        setNoticePreset("");
        setNoticeCustom("");
        setSelectedVendorId("");
        setSelectedJobId("");
      }

      if (linkWarning) {
        setToast({
          message: `Candidate saved, but job link failed: ${linkWarning}`,
          variant: "partial",
        });
      } else {
        setToast({
          message: isEdit ? "Candidate updated." : "Candidate added to pool.",
          variant: "success",
        });
      }
      onCreated(saved);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409) {
        const payload = err.payload as { candidate_id?: number | null } | null | undefined;
        setDuplicateInfo({
          message: err.message || "A candidate with this email already exists.",
          candidateId: payload?.candidate_id != null ? Number(payload.candidate_id) : null,
        });
      } else {
        const msg = err instanceof Error ? err.message : "Something went wrong";
        const rid = err instanceof ApiError ? err.requestId : undefined;
        setToast({ message: msg, variant: "error", requestId: rid });
      }
    } finally {
      setSubmitting(false);
    }
  }

  const isBusy = submitting || parsing;
  const resumeHref = resumeUrl ? normalizeResumeLink(resumeUrl) || resumeUrl : null;

  return (
    <div className="relative">
      {toast ? (
        <Toast
          message={toast.message}
          variant={toast.variant}
          requestId={toast.requestId}
          onClose={() => setToast(null)}
          autoHideMs={toast.variant === "error" || toast.variant === "partial" ? 5000 : 2500}
        />
      ) : null}

      {!isEdit && draftBanner ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 text-xs text-teal-950">
          <span>
            Unsaved draft{draftBanner.savedAt ? ` · ${new Date(draftBanner.savedAt).toLocaleString()}` : ""}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={restoreDraft} className="rounded-lg border border-teal-300 bg-white px-2.5 py-1 font-semibold text-[#0f766e] hover:bg-teal-100">
              Restore
            </button>
            <button type="button" onClick={clearDraft} className="font-semibold text-teal-800 hover:underline">
              Discard
            </button>
          </div>
        </div>
      ) : null}

      {duplicateInfo ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden />
            <div>
              <div className="font-semibold">{duplicateInfo.message}</div>
              <div className="mt-0.5 text-xs text-amber-800">No existing data was overwritten.</div>
            </div>
          </div>
          {duplicateInfo.candidateId ? (
            <Link
              href={`/candidates/${duplicateInfo.candidateId}`}
              className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              Open existing profile
            </Link>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Resume drop / auto-parse */}
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3.5 dark:border-slate-700 dark:bg-slate-800/50">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="candidate-resume-file"
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:border-[#0f766e] hover:text-[#0f766e] dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200"
            >
              {parsing ? <Loader2 className="h-4 w-4 animate-spin text-[#0f766e]" aria-hidden /> : <FileUp className="h-4 w-4" aria-hidden />}
              {parsing
                ? "Auto-filling from resume…"
                : resumeFile
                  ? resumeFile.name
                  : resumeUrl
                    ? "Replace resume (PDF/DOC/DOCX)"
                    : "Choose resume to auto-fill (PDF/DOC/DOCX)"}
            </label>
            <div className="flex items-center gap-3 text-xs">
              {resumeFile && !parsing ? (
                <button
                  type="button"
                  onClick={() => void parseSelectedFile(resumeFile)}
                  className="inline-flex items-center gap-1 font-semibold text-[#0f766e] hover:underline"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Re-parse
                </button>
              ) : null}
              {resumeHref ? (
                <a href={resumeHref} target="_blank" rel="noreferrer" className="font-semibold text-[#0f766e] hover:underline">
                  View current resume
                </a>
              ) : null}
            </div>
          </div>
          <input
            id="candidate-resume-file"
            type="file"
            accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="sr-only"
            disabled={isBusy}
            onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
          />
          <p className="mt-1.5 text-[11px] text-slate-500">
            Select a PDF/DOC/DOCX to parse locally and pre-fill name, email, phone, location, LinkedIn, and skills (max 10 MB).
          </p>
        </div>

        {/* Clean 2-column form */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className={UI.label}>Full name <span className="text-rose-600">*</span></label>
            <input className={UI.input} value={fullName} onChange={(e) => setFullName(e.target.value)} required placeholder="e.g. Priya Sharma" />
          </div>
          <div>
            <label className={UI.label}>Email <span className="text-rose-600">*</span></label>
            <input type="email" className={UI.input} value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="name@email.com" />
          </div>
          <div>
            <label className={UI.label}>Phone</label>
            <input className={UI.input} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98…" />
          </div>
          <div>
            <label className={UI.label}>Location</label>
            <input className={UI.input} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Hyderabad, Bengaluru…" />
          </div>
          <div>
            <label className={UI.label}>LinkedIn</label>
            <input className={UI.input} value={linkedinUrl} onChange={(e) => setLinkedinUrl(e.target.value)} placeholder="https://linkedin.com/in/…" />
          </div>
          <div>
            <label className={UI.label}>Website / portfolio</label>
            <input className={UI.input} value={websiteUrl} onChange={(e) => setWebsiteUrl(e.target.value)} placeholder="https://…" />
          </div>
          <div className="sm:col-span-2">
            <label className={UI.label}>Skills (comma separated)</label>
            <input className={UI.input} value={skillsText} onChange={(e) => setSkillsText(e.target.value)} placeholder="React, TypeScript, Node.js…" />
          </div>
          <div>
            <label className={UI.label}>Current salary (annual)</label>
            <input inputMode="numeric" className={UI.input} value={currentSalary} onChange={(e) => setCurrentSalary(e.target.value)} placeholder="e.g. 1200000" />
          </div>
          <div>
            <label className={UI.label}>Expected salary (annual)</label>
            <input inputMode="numeric" className={UI.input} value={expectedSalary} onChange={(e) => setExpectedSalary(e.target.value)} placeholder="e.g. 1500000" />
          </div>
          <div>
            <label className={UI.label}>Notice period</label>
            <select className={UI.select} value={noticePreset} onChange={(e) => setNoticePreset(e.target.value)} disabled={isBusy}>
              {NOTICE_OPTIONS.map((opt) => (
                <option key={opt || "none"} value={opt}>
                  {opt || "Not specified"}
                </option>
              ))}
            </select>
            {noticePreset === "Custom" ? (
              <input
                className={`${UI.input} mt-2`}
                value={noticeCustom}
                onChange={(e) => setNoticeCustom(e.target.value)}
                placeholder="e.g. 20 days / negotiable"
              />
            ) : null}
          </div>

          {!isEdit ? (
            <>
              <div>
                <label className={UI.label}>Filter jobs by client</label>
                <select
                  className={UI.select}
                  value={selectedVendorId}
                  onChange={(e) => {
                    setSelectedVendorId(e.target.value);
                    setSelectedJobId("");
                  }}
                  disabled={isBusy}
                >
                  <option value="">All clients</option>
                  {clients.map((v) => (
                    <option key={v.id} value={String(v.id)}>{v.name}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={UI.label}>Apply to job (optional)</label>
                <select className={UI.select} value={selectedJobId} onChange={(e) => setSelectedJobId(e.target.value)} disabled={isBusy}>
                  <option value="">None — save candidate only</option>
                  {filteredJobs.map((j) => (
                    <option key={j.id} value={String(j.id)}>
                      {j.title}{j.company ? ` · ${j.company}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              disabled={isBusy}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          ) : null}
          <button
            type="submit"
            disabled={isBusy}
            className="inline-flex min-w-[140px] items-center justify-center gap-2 rounded-xl bg-[#0f766e] px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#0d5f59] disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {submitting ? "Saving…" : isEdit ? "Save changes" : "Save candidate"}
          </button>
        </div>
      </form>
    </div>
  );
}
