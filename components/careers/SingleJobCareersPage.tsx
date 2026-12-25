"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Calendar, Clock3, MapPin, Send } from "lucide-react";
import type { PublicCareersJob } from "@/lib/careersPublicJob";
import CareersSiteHeader from "@/components/careers/CareersSiteHeader";
import CareersSiteFooter from "@/components/careers/CareersSiteFooter";

const EMPTY_SINGLE_JOB_FORM = {
  full_name: "",
  email: "",
  phone: "",
  experience: "",
  notice_period: "",
  current_salary: "",
  expected_salary: "",
  location: "",
  consent: false,
  whatsapp_opt_in: false,
};

const INPUT_CLASS =
  "w-full rounded-xl border border-[#27272a] bg-[#09090b] px-3.5 py-2.5 text-sm text-[#fafafa] placeholder:text-[#71717a] outline-none transition focus:border-[#2563eb] focus:ring-2 focus:ring-[#2563eb]/25";

function formatPosted(d: string | null) {
  if (!d) return "Recently posted";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(d));
  } catch {
    return d;
  }
}

function sessionKey() {
  try {
    const key = "careers_session_id";
    let value = localStorage.getItem(key);
    if (!value) {
      value =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(key, value);
    }
    return value;
  } catch {
    return "anon";
  }
}

function heroDescription(job: PublicCareersJob) {
  const parts = [
    job.location?.trim(),
    job.employment_type?.trim(),
    job.experience_requirement?.trim(),
  ].filter(Boolean);
  return parts.length > 0
    ? parts.join(" • ")
    : "Explore the role details below and apply directly in a few minutes.";
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#a1a1aa]">
      {children}
      <span className="text-[#ef4444]" aria-hidden>
        *
      </span>
    </span>
  );
}

export default function SingleJobCareersPage({ job }: { job: PublicCareersJob }) {
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [resumeName, setResumeName] = useState("");
  const [form, setForm] = useState(EMPTY_SINGLE_JOB_FORM);

  const track = useCallback(
    async (eventType: string, meta?: Record<string, unknown>) => {
      try {
        await fetch("/api/careers/track", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event_type: eventType,
            job_id: job.id,
            session_id: sessionKey(),
            meta,
          }),
        });
      } catch {
        // ignore analytics failures on public page
      }
    },
    [job.id]
  );

  useEffect(() => {
    void track("open_public_page", { page: "single_job_share" });
    void track("view_jd", { page: "single_job_share" });
  }, [track]);

  const isDirty = useMemo(
    () =>
      Boolean(form.full_name.trim()) ||
      Boolean(form.email.trim()) ||
      Boolean(form.phone.trim()) ||
      Boolean(form.experience.trim()) ||
      Boolean(form.notice_period.trim()) ||
      Boolean(form.current_salary.trim()) ||
      Boolean(form.expected_salary.trim()) ||
      Boolean(form.location.trim()) ||
      form.consent ||
      Boolean(resumeName.trim()),
    [form, resumeName]
  );

  const confirmDiscard = useCallback(() => {
    if (typeof window === "undefined") return true;
    return window.confirm("Unsaved data will be lost. Are you sure you want to leave?");
  }, []);

  const onBrandNavigate = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (submitting) {
        e.preventDefault();
        return;
      }
      if (isDirty && !confirmDiscard()) {
        e.preventDefault();
      }
    },
    [confirmDiscard, isDirty, submitting]
  );

  useEffect(() => {
    if (!isDirty || submitting) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty, submitting]);

  const summaryLine = useMemo(() => heroDescription(job), [job]);

  async function onApplySubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    const fd = new FormData(e.currentTarget);
    fd.set("job_id", String(job.id));
    fd.set("role_title", job.title);
    fd.set("session_id", sessionKey());
    fd.set("consent", form.consent ? "true" : "false");
    fd.set("whatsapp_opt_in", form.whatsapp_opt_in ? "true" : "false");
    try {
      const res = await fetch("/api/careers/apply", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(typeof data.error === "string" ? data.error : "Submission failed");
        setSubmitting(false);
        return;
      }
      const title = encodeURIComponent(String(data.job_title || job.title || ""));
      window.location.href = `/careers/success?title=${title}`;
    } catch {
      setFormError("Network error. Please try again.");
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#09090b] text-[#fafafa]">
      <CareersSiteHeader
        onBrandNavigate={onBrandNavigate}
        secondaryLink={{ label: "View all open jobs", href: "/careers" }}
      />

      <main className="mx-auto grid w-full max-w-7xl flex-1 gap-8 px-5 py-12 md:px-10 lg:grid-cols-[1.18fr_0.82fr] lg:py-16">
        <section className="space-y-6">
          <div className="relative overflow-hidden rounded-3xl border border-[#27272a] bg-[#121214] p-8 sm:p-10">
            <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-[#2563eb]/15 blur-[90px]" />
            <div className="relative inline-flex items-center gap-2 rounded-full border border-[#2563eb]/35 bg-[#2563eb]/10 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-widest text-[#60a5fa]">
              Direct Application
            </div>
            <h1 className="relative mt-5 font-display text-3xl font-bold tracking-tight text-[#fafafa] sm:text-4xl">
              {job.title}
            </h1>
            <p className="relative mt-4 max-w-3xl text-base leading-relaxed text-[#a1a1aa]">{summaryLine}</p>
            <div className="relative mt-6 flex flex-wrap gap-2.5 text-sm text-[#d4d4d8]">
              <span className="inline-flex items-center gap-2 rounded-full border border-[#27272a] bg-[#09090b] px-3.5 py-1.5">
                <MapPin className="h-4 w-4 text-[#2563eb]" />
                {job.location}
              </span>
              <span className="inline-flex items-center gap-2 rounded-full border border-[#27272a] bg-[#09090b] px-3.5 py-1.5">
                <Clock3 className="h-4 w-4 text-[#2563eb]" />
                {job.employment_type?.trim() || "Employment type not specified"}
              </span>
              <span className="inline-flex items-center gap-2 rounded-full border border-[#27272a] bg-[#09090b] px-3.5 py-1.5">
                <Calendar className="h-4 w-4 text-[#2563eb]" />
                {formatPosted(job.created_at)}
              </span>
            </div>
          </div>

          <div className="rounded-3xl border border-[#27272a] bg-[#121214] p-8 sm:p-10">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#27272a] pb-6">
              <div>
                <h2 className="font-display text-2xl font-bold text-[#fafafa]">Job description</h2>
                <p className="mt-1 text-sm text-[#a1a1aa]">Review the role details and apply directly.</p>
              </div>
              {job.experience_requirement?.trim() ? (
                <div className="rounded-2xl border border-[#27272a] bg-[#09090b] px-4 py-3 text-sm text-[#fafafa]">
                  <span className="block font-mono text-[10px] uppercase tracking-widest text-[#71717a]">
                    Experience
                  </span>
                  {job.experience_requirement}
                </div>
              ) : null}
            </div>
            <div className="mt-6 max-w-none whitespace-pre-wrap text-sm leading-relaxed text-[#d4d4d8] sm:text-base">
              {job.description?.trim() || "The detailed role description will be shared during the application review."}
            </div>
          </div>
        </section>

        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div className="rounded-3xl border border-[#27272a] bg-[#121214] p-6 sm:p-8">
            <div>
              <h2 className="font-display text-xl font-bold text-[#fafafa]">Apply for this role</h2>
              <p className="mt-1 text-sm text-[#a1a1aa]">Your application goes directly to our recruiting team.</p>
              <p className="mt-2 text-xs text-[#71717a]">
                Fields marked<span className="text-[#ef4444]"> *</span> are required
              </p>
            </div>

            <form className="relative mt-6 space-y-4" onSubmit={onApplySubmit}>
              <div className="absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0" aria-hidden>
                <label htmlFor="single-job-hp">Company website</label>
                <input id="single-job-hp" name="company_site" type="text" tabIndex={-1} autoComplete="off" />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-sm">
                  <FieldLabel>Full name</FieldLabel>
                  <input
                    required
                    name="full_name"
                    value={form.full_name}
                    onChange={(e) => setForm((s) => ({ ...s, full_name: e.target.value }))}
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <FieldLabel>Email</FieldLabel>
                  <input
                    required
                    type="email"
                    name="email"
                    value={form.email}
                    onChange={(e) => setForm((s) => ({ ...s, email: e.target.value }))}
                    className={INPUT_CLASS}
                  />
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-sm">
                  <FieldLabel>Phone</FieldLabel>
                  <input
                    required
                    name="phone"
                    value={form.phone}
                    onChange={(e) => setForm((s) => ({ ...s, phone: e.target.value }))}
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <FieldLabel>Current location</FieldLabel>
                  <input
                    required
                    name="location"
                    value={form.location}
                    onChange={(e) => setForm((s) => ({ ...s, location: e.target.value }))}
                    className={INPUT_CLASS}
                  />
                </label>
              </div>

              <label className="block space-y-1.5 text-sm">
                <FieldLabel>Professional experience</FieldLabel>
                <textarea
                  required
                  minLength={20}
                  name="experience"
                  rows={4}
                  value={form.experience}
                  onChange={(e) => setForm((s) => ({ ...s, experience: e.target.value }))}
                  placeholder="Brief overview of your roles, skills, and impact…"
                  className={INPUT_CLASS}
                />
              </label>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-sm">
                  <FieldLabel>Notice period</FieldLabel>
                  <input
                    required
                    name="notice_period"
                    value={form.notice_period}
                    onChange={(e) => setForm((s) => ({ ...s, notice_period: e.target.value }))}
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <FieldLabel>Resume</FieldLabel>
                  <input
                    required
                    type="file"
                    name="resume"
                    accept=".pdf,.doc,.docx"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0] ?? null;
                      setResumeName(file?.name ?? "");
                      void track("resume_file_selected", { page: "single_job_share" });
                    }}
                    className="block w-full rounded-xl border border-[#27272a] bg-[#09090b] px-2.5 py-2 text-xs text-[#d4d4d8] file:mr-2.5 file:rounded-full file:border-0 file:bg-[#2563eb] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-[#1d4ed8]"
                  />
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-sm">
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#a1a1aa]">
                    Current salary (optional)
                  </span>
                  <input
                    name="current_salary"
                    inputMode="decimal"
                    placeholder="e.g. 1200000"
                    value={form.current_salary}
                    onChange={(e) => setForm((s) => ({ ...s, current_salary: e.target.value }))}
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#a1a1aa]">
                    Expected salary (optional)
                  </span>
                  <input
                    name="expected_salary"
                    inputMode="decimal"
                    placeholder="e.g. 1500000"
                    value={form.expected_salary}
                    onChange={(e) => setForm((s) => ({ ...s, expected_salary: e.target.value }))}
                    className={INPUT_CLASS}
                  />
                </label>
              </div>

              <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-[#27272a] bg-[#09090b] px-4 py-3 text-xs text-[#d4d4d8]">
                <input
                  required
                  type="checkbox"
                  name="consent"
                  checked={form.consent}
                  onChange={(e) => setForm((s) => ({ ...s, consent: e.target.checked }))}
                  className="mt-0.5 h-4 w-4 rounded border-[#3f3f46] bg-[#121214]"
                />
                <span>
                  <span className="text-[#ef4444]" aria-hidden>
                    *{" "}
                  </span>
                  I agree to the secure processing of my application data for this hiring process.
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-[#27272a] bg-[#09090b] px-4 py-3 text-xs text-[#a1a1aa]">
                <input
                  type="checkbox"
                  name="whatsapp_opt_in"
                  checked={form.whatsapp_opt_in}
                  onChange={(e) => setForm((s) => ({ ...s, whatsapp_opt_in: e.target.checked }))}
                  className="mt-0.5 h-4 w-4 rounded border-[#3f3f46] bg-[#121214]"
                />
                <span>
                  Optional: Send me interview updates &amp; reminders on WhatsApp (reply STOP anytime to opt out).
                </span>
              </label>

              {formError ? (
                <div role="alert" className="rounded-2xl border border-[#ef4444]/40 bg-[#ef4444]/10 px-4 py-3 text-sm text-red-200">
                  {formError}
                </div>
              ) : null}

              <button
                type="submit"
                disabled={submitting}
                onClick={() => void track("apply_submit_click", { page: "single_job_share" })}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#2563eb] px-6 text-sm font-semibold text-white shadow-[0_0_24px_rgba(37,99,235,0.28)] transition hover:bg-[#1d4ed8] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Send className="h-4 w-4" />
                {submitting ? "Submitting application..." : "Apply now"}
              </button>
            </form>
          </div>
        </aside>
      </main>

      <CareersSiteFooter />
    </div>
  );
}
