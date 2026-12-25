"use client";

import React, { useCallback, useEffect, useId, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDown,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  MapPin,
  Search,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import CareersSiteHeader from "@/components/careers/CareersSiteHeader";
import CareersSiteFooter from "@/components/careers/CareersSiteFooter";

type PublicJob = {
  id: number;
  title: string;
  location: string;
  status: string;
  open_positions: number;
  employment_type: string;
  description: string | null;
  experience_requirement: string | null;
  created_at: string | null;
};

const EMPTY_APPLY_FORM = {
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

const HIRING_STEPS = [
  { num: 1, label: "DISCOVER", active: false },
  { num: 2, label: "APPLY", active: true },
  { num: 3, label: "SCREEN", active: false },
  { num: 4, label: "INTERVIEW", active: false },
  { num: 5, label: "ASSESS", active: false },
  { num: 6, label: "JOIN", active: false },
];

const INPUT_CLASS =
  "mt-1.5 w-full rounded-xl border border-[#27272a] bg-[#09090b] px-3.5 py-2.5 text-sm text-[#fafafa] placeholder:text-[#71717a] outline-none transition focus:border-[#2563eb] focus:ring-2 focus:ring-[#2563eb]/25";

function formatPosted(d: string | null) {
  if (!d) return "—";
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
    const k = "careers_session_id";
    let v = localStorage.getItem(k);
    if (!v) {
      v =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : String(Date.now()) + Math.random().toString(36).slice(2);
      localStorage.setItem(k, v);
    }
    return v;
  } catch {
    return "anon";
  }
}

export default function CareersPortal() {
  const baseId = useId();
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [jobs, setJobs] = useState<PublicJob[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [jdJob, setJdJob] = useState<PublicJob | null>(null);
  const [applyJob, setApplyJob] = useState<PublicJob | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [resumeName, setResumeName] = useState<string>("");
  const [form, setForm] = useState(EMPTY_APPLY_FORM);
  const [query, setQuery] = useState("");

  const filteredJobs = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return jobs;
    return jobs.filter((job) =>
      [job.title, job.location, job.employment_type, job.experience_requirement].some((value) =>
        String(value || "").toLowerCase().includes(term)
      )
    );
  }, [jobs, query]);

  const track = useCallback(async (event_type: string, job_id?: number | null) => {
    try {
      await fetch("/api/careers/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_type,
          job_id: job_id ?? null,
          session_id: sessionKey(),
        }),
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/careers/jobs", { cache: "no-store" });
        const data = await res.json();
        if (cancelled) return;
        if (data.configured === false) {
          setConfigured(false);
          setJobs([]);
          return;
        }
        setConfigured(true);
        const list = Array.isArray(data.jobs) ? data.jobs : [];
        setJobs(list);
        if (list.length >= 0) void track("view_job_list");
      } catch {
        if (!cancelled) {
          setLoadError("We couldn’t load openings right now. Please try again shortly.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [track]);

  function openJd(job: PublicJob) {
    setJdJob(job);
    void track("view_jd", job.id);
  }

  function openApply(job: PublicJob) {
    setForm(EMPTY_APPLY_FORM);
    setResumeName("");
    setApplyJob(job);
    setFormError(null);
    void track("start_apply", job.id);
  }

  const isApplyDirty = useMemo(() => {
    if (!applyJob) return false;
    return (
      Boolean(form.full_name.trim()) ||
      Boolean(form.email.trim()) ||
      Boolean(form.phone.trim()) ||
      Boolean(form.experience.trim()) ||
      Boolean(form.notice_period.trim()) ||
      Boolean(form.current_salary.trim()) ||
      Boolean(form.expected_salary.trim()) ||
      Boolean(form.location.trim()) ||
      form.consent ||
      Boolean(resumeName.trim())
    );
  }, [applyJob, form, resumeName]);

  const confirmDiscard = useCallback(() => {
    if (typeof window === "undefined") return true;
    return window.confirm("Unsaved data will be lost. Are you sure you want to leave?");
  }, []);

  const closeApply = useCallback(() => {
    if (submitting) return;
    if (isApplyDirty && !confirmDiscard()) return;
    setApplyJob(null);
    setForm(EMPTY_APPLY_FORM);
    setResumeName("");
    setFormError(null);
  }, [confirmDiscard, isApplyDirty, submitting]);

  const onBrandNavigate = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (submitting) {
        e.preventDefault();
        return;
      }
      if (applyJob && isApplyDirty && !confirmDiscard()) {
        e.preventDefault();
      }
    },
    [applyJob, confirmDiscard, isApplyDirty, submitting]
  );

  useEffect(() => {
    if (!applyJob || !isApplyDirty || submitting) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [applyJob, isApplyDirty, submitting]);

  useEffect(() => {
    if (!jdJob && !applyJob) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (applyJob) {
        closeApply();
      } else if (jdJob) {
        setJdJob(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [applyJob, closeApply, jdJob]);

  async function onApplySubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!applyJob) return;
    setSubmitting(true);
    setFormError(null);
    const fd = new FormData(e.currentTarget);
    fd.set("job_id", String(applyJob.id));
    fd.set("role_title", applyJob.title);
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
      const title = encodeURIComponent(String(data.job_title || applyJob.title || ""));
      window.location.href = `/careers/success?title=${title}`;
    } catch {
      setFormError("Network error. Please try again.");
      setSubmitting(false);
    }
  }

  const heroSubtitle = useMemo(
    () =>
      "Discover roles that match your craft — transparent job descriptions, a single secure application, and a direct line to our recruiting team.",
    []
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#09090b] text-[#fafafa]">
      <CareersSiteHeader onBrandNavigate={onBrandNavigate} />

      <main className="flex-1">
        {/* Editorial Hero matching www.aasthix.com/careers */}
        <section className="relative overflow-hidden border-b border-[#27272a] bg-[#09090b]">
          <div className="pointer-events-none absolute -top-28 left-1/4 h-80 w-80 rounded-full bg-[#2563eb]/15 blur-[120px]" />
          <div className="pointer-events-none absolute -bottom-24 right-10 h-64 w-64 rounded-full bg-[#2563eb]/10 blur-[110px]" />
          <div className="relative mx-auto max-w-7xl px-5 pb-16 pt-16 sm:pb-20 sm:pt-24 md:px-10">
            <div className="max-w-4xl">
              <p className="mb-5 text-xs font-semibold uppercase tracking-[0.2em] text-[#2563eb] sm:text-sm">
                CAREERS AT AASTHIX
              </p>
              <h1 className="font-display text-4xl font-bold leading-[1.08] tracking-tight text-[#fafafa] sm:text-5xl md:text-6xl">
                Build meaningful work with AASTHIX
              </h1>
              <p className="mt-6 max-w-2xl text-base leading-relaxed text-[#a1a1aa] sm:text-lg md:text-xl">
                {heroSubtitle}
              </p>
              <div className="mt-10 flex flex-col gap-3.5 sm:flex-row sm:items-center">
                <a
                  href="#open-positions"
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#2563eb] px-8 text-sm font-semibold text-white shadow-[0_0_24px_rgba(37,99,235,0.28)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#1d4ed8] hover:shadow-[0_0_30px_rgba(37,99,235,0.38)] active:scale-[0.98] sm:text-base"
                >
                  Explore Open Roles
                  <ArrowDown className="h-4 w-4" />
                </a>
                <a
                  href="https://www.aasthix.com/about"
                  onClick={onBrandNavigate}
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-[#27272a] bg-transparent px-8 text-sm font-medium text-[#fafafa] transition-all duration-200 hover:-translate-y-0.5 hover:border-white/20 hover:bg-white/5 active:scale-[0.98] sm:text-base"
                >
                  Learn About Aasthix
                  <ExternalLink className="h-4 w-4 text-[#a1a1aa]" />
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* Open positions section */}
        <section id="open-positions" className="scroll-mt-20 border-b border-[#27272a] bg-[#09090b] py-16 sm:py-20">
          <div className="mx-auto max-w-7xl px-5 md:px-10">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="font-display text-3xl font-bold tracking-tight text-[#fafafa]">Open positions</h2>
                  {configured === true && !loadError ? (
                    <span className="inline-flex items-center gap-2 rounded-full border border-[#27272a] bg-[#121214] px-3 py-1 font-mono text-xs text-[#a1a1aa]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#2563eb]" />
                      {filteredJobs.length} {filteredJobs.length === 1 ? "role" : "roles"}
                      {query.trim() ? ` matching` : " open"}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 text-sm text-[#a1a1aa] sm:text-base">
                  Only active roles with available headcount are listed.
                </p>
              </div>
              <label className="relative block w-full sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a1a1aa]" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search roles or locations"
                  className="h-11 w-full rounded-full border border-[#27272a] bg-[#121214] pl-10 pr-9 text-sm text-[#fafafa] placeholder:text-[#71717a] outline-none transition focus:border-[#2563eb] focus:ring-2 focus:ring-[#2563eb]/25"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[#a1a1aa] hover:bg-white/10 hover:text-[#fafafa]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </label>
            </div>

            {loadError && (
              <div role="alert" className="mt-8 rounded-2xl border border-[#ef4444]/40 bg-[#ef4444]/10 px-5 py-4 text-sm text-red-200">
                {loadError}
              </div>
            )}

            {configured === false && (
              <div className="mt-8 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-5 py-4 text-sm text-amber-200">
                The public careers portal is not configured yet. Please check back soon or reach out through our main
                channels.
              </div>
            )}

            {configured === null && !loadError && (
              <div className="mt-8 space-y-3 rounded-3xl border border-[#27272a] bg-[#121214] p-6">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="h-14 animate-pulse rounded-xl bg-[#1e1e24]" />
                ))}
              </div>
            )}

            {configured === true && jobs.length === 0 && !loadError && (
              <div className="mt-8 rounded-3xl border border-[#27272a] bg-[#121214] px-6 py-12 text-center text-sm text-[#a1a1aa]">
                There are no open positions at the moment. Follow us for future openings.
              </div>
            )}

            {jobs.length > 0 && filteredJobs.length === 0 && (
              <div className="mt-8 rounded-3xl border border-[#27272a] bg-[#121214] px-6 py-12 text-center">
                <p className="text-sm text-[#a1a1aa]">
                  No open roles match <span className="font-semibold text-[#fafafa]">&ldquo;{query.trim()}&rdquo;</span>.
                </p>
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="mt-4 inline-flex h-10 items-center justify-center rounded-full border border-[#27272a] px-5 text-xs font-semibold text-[#fafafa] transition hover:border-white/20 hover:bg-white/5"
                >
                  Clear search
                </button>
              </div>
            )}

            {filteredJobs.length > 0 && (
              <>
                {/* Desktop table */}
                <div className="mt-8 hidden overflow-hidden rounded-3xl border border-[#27272a] bg-[#121214] md:block">
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-[#27272a] bg-[#1e1e24] font-mono text-[11px] uppercase tracking-widest text-[#a1a1aa]">
                          <th className="whitespace-nowrap px-6 py-4 font-semibold">Date posted</th>
                          <th className="whitespace-nowrap px-6 py-4 font-semibold">Role</th>
                          <th className="whitespace-nowrap px-6 py-4 font-semibold">Type</th>
                          <th className="whitespace-nowrap px-6 py-4 font-semibold">Experience</th>
                          <th className="whitespace-nowrap px-6 py-4 text-right font-semibold">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#27272a]">
                        {filteredJobs.map((job) => (
                          <tr key={job.id} className="transition-colors hover:bg-[#18181b]">
                            <td className="whitespace-nowrap px-6 py-5 text-[#a1a1aa]">
                              <span className="inline-flex items-center gap-2">
                                <Calendar className="h-3.5 w-3.5 text-[#71717a]" />
                                {formatPosted(job.created_at)}
                              </span>
                            </td>
                            <td className="px-6 py-5">
                              <div className="font-semibold text-[#fafafa]">{job.title}</div>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#a1a1aa]">
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="h-3.5 w-3.5 text-[#2563eb]" />
                                  {job.location}
                                </span>
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-6 py-5">
                              <span className="inline-flex rounded-full border border-[#27272a] bg-[#09090b] px-3 py-1 text-xs font-medium text-[#d4d4d8]">
                                {job.employment_type || "—"}
                              </span>
                            </td>
                            <td className="max-w-xs px-6 py-5 text-[#a1a1aa]">
                              {job.experience_requirement?.trim() || "—"}
                            </td>
                            <td className="whitespace-nowrap px-6 py-5 text-right">
                              <div className="flex flex-wrap justify-end gap-2.5">
                                <button
                                  type="button"
                                  onClick={() => openJd(job)}
                                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#27272a] bg-transparent px-4 text-xs font-semibold text-[#fafafa] transition hover:border-white/25 hover:bg-white/5"
                                >
                                  <FileText className="h-3.5 w-3.5 text-[#a1a1aa]" />
                                  View JD
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openApply(job)}
                                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#2563eb] px-5 text-xs font-semibold text-white transition hover:bg-[#1d4ed8] hover:shadow-[0_0_16px_rgba(37,99,235,0.3)]"
                                >
                                  Apply
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Mobile cards */}
                <div className="mt-6 grid grid-cols-1 gap-4 md:hidden">
                  {filteredJobs.map((job) => (
                    <article
                      key={job.id}
                      className="rounded-2xl border border-[#27272a] bg-[#121214] p-5 transition hover:border-[#3f3f46]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#a1a1aa]">
                        <span className="inline-flex items-center gap-1.5 font-mono">
                          <Calendar className="h-3.5 w-3.5 text-[#71717a]" />
                          {formatPosted(job.created_at)}
                        </span>
                        {job.employment_type ? (
                          <span className="rounded-full border border-[#27272a] bg-[#09090b] px-2.5 py-0.5 text-[11px] font-medium text-[#d4d4d8]">
                            {job.employment_type}
                          </span>
                        ) : null}
                      </div>
                      <h3 className="mt-3 font-display text-lg font-bold leading-snug text-[#fafafa]">
                        {job.title}
                      </h3>
                      <div className="mt-2.5 space-y-1.5 text-xs text-[#a1a1aa]">
                        <p className="inline-flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-[#2563eb]" />
                          <span>{job.location}</span>
                        </p>
                        {job.experience_requirement?.trim() ? (
                          <p className="text-[#a1a1aa]">Experience: {job.experience_requirement}</p>
                        ) : null}
                      </div>
                      <div className="mt-5 flex gap-2.5">
                        <button
                          type="button"
                          onClick={() => openJd(job)}
                          className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#27272a] bg-transparent px-4 text-xs font-semibold text-[#fafafa] transition hover:border-white/25 hover:bg-white/5"
                        >
                          <FileText className="h-3.5 w-3.5 text-[#a1a1aa]" />
                          View JD
                        </button>
                        <button
                          type="button"
                          onClick={() => openApply(job)}
                          className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#2563eb] px-4 text-xs font-semibold text-white transition hover:bg-[#1d4ed8]"
                        >
                          Apply
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>

        {/* About & Hiring Journey matching www.aasthix.com/careers alternating surface */}
        <section className="border-b border-[#27272a] bg-[#121214] py-20 sm:py-24">
          <div className="mx-auto max-w-7xl px-5 md:px-10">
            <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
              <div className="lg:col-span-5">
                <p className="mb-3 inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-widest text-[#2563eb]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  About AASTHIX
                </p>
                <h2 className="font-display text-3xl font-bold tracking-tight text-[#fafafa]">
                  Work close to real technology problems.
                </h2>
                <p className="mt-5 text-sm leading-relaxed text-[#a1a1aa] sm:text-base">
                  AASTHIX partners with enterprises to design, build, and run mission-critical technology programs. We
                  value craft, ownership, and clarity — from how we scope work to how we grow teams. Our hiring process
                  is built to respect your time: realistic job descriptions, structured interviews, and timely feedback
                  at every step.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
                {[
                  "Enterprise delivery mindset with product-grade engineering standards",
                  "Transparent stages from application to offer",
                  "Hybrid-friendly roles across key locations",
                  "Data handled securely — no third-party form providers",
                ].map((item) => (
                  <div
                    key={item}
                    className="flex gap-3 rounded-2xl border border-[#27272a] bg-[#09090b] p-5 text-sm leading-relaxed text-[#d4d4d8]"
                  >
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#10b981]" />
                    <span>{item}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-16 border-t border-[#27272a] pt-14">
              <div className="mb-10 text-center">
                <h3 className="font-display text-2xl font-bold tracking-tight text-[#fafafa] sm:text-3xl">
                  The Hiring Journey
                </h3>
                <p className="mt-2 text-sm text-[#a1a1aa]">
                  Applications are submitted and processed through the Aasthix Talent platform.
                </p>
              </div>
              <div className="flex flex-col items-start justify-between gap-4 font-mono text-xs font-bold tracking-widest text-[#a1a1aa] md:flex-row md:items-center md:gap-2 lg:text-sm">
                {HIRING_STEPS.map((step, idx) => (
                  <React.Fragment key={step.num}>
                    <div className="flex items-center">
                      <span
                        className={`mr-3 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs ${
                          step.active
                            ? "border-[#2563eb] bg-[#2563eb]/15 text-[#2563eb]"
                            : "border-[#27272a] bg-[#09090b] text-[#fafafa]"
                        }`}
                      >
                        {step.num}
                      </span>
                      <span className={step.active ? "text-[#fafafa]" : undefined}>{step.label}</span>
                    </div>
                    {idx < HIRING_STEPS.length - 1 ? (
                      <ArrowRight className="hidden h-4 w-4 shrink-0 text-[#3f3f46] md:block" aria-hidden />
                    ) : null}
                  </React.Fragment>
                ))}
              </div>
              <p className="mt-8 text-center font-mono text-[11px] uppercase tracking-widest text-[#71717a]">
                * Assessment steps may vary by role.
              </p>
            </div>
          </div>
        </section>
      </main>

      <CareersSiteFooter />

      {/* JD modal */}
      <AnimatePresence>
        {jdJob && (
          <motion.div
            className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <button
              type="button"
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              aria-label="Close"
              onClick={() => setJdJob(null)}
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${baseId}-jd-title`}
              initial={{ opacity: 0, y: 40, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 24, scale: 0.98 }}
              transition={{ type: "spring", damping: 26, stiffness: 320 }}
              className="relative z-10 flex max-h-[min(88vh,900px)] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-[#27272a] bg-[#121214] shadow-2xl sm:rounded-3xl"
            >
              <div className="flex items-start justify-between gap-4 border-b border-[#27272a] bg-[#09090b] px-6 py-5">
                <div>
                  <h3 id={`${baseId}-jd-title`} className="font-display text-xl font-bold text-[#fafafa]">
                    {jdJob.title}
                  </h3>
                  <p className="mt-1 inline-flex items-center gap-1.5 text-sm text-[#a1a1aa]">
                    <MapPin className="h-3.5 w-3.5 text-[#2563eb]" />
                    {jdJob.location}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close job description"
                  onClick={() => setJdJob(null)}
                  className="rounded-lg p-2 text-[#a1a1aa] transition hover:bg-white/10 hover:text-[#fafafa]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                <div className="flex flex-wrap gap-2 text-xs text-[#d4d4d8]">
                  <span className="rounded-full border border-[#27272a] bg-[#09090b] px-3 py-1">
                    {jdJob.employment_type}
                  </span>
                  {jdJob.experience_requirement ? (
                    <span className="rounded-full border border-[#27272a] bg-[#09090b] px-3 py-1">
                      {jdJob.experience_requirement}
                    </span>
                  ) : null}
                  <span className="rounded-full border border-[#27272a] bg-[#09090b] px-3 py-1">
                    {jdJob.open_positions} open headcount
                  </span>
                </div>
                <div className="mt-6 max-w-none">
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#d4d4d8]">
                    {jdJob.description?.trim() || "Full job description will be shared during the hiring process."}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[#27272a] bg-[#09090b] px-6 py-4">
                <a
                  href={`/careers/job/${jdJob.id}`}
                  className="inline-flex h-10 items-center gap-1.5 text-xs font-semibold text-[#60a5fa] hover:text-[#93c5fd]"
                >
                  Open shareable link
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() => setJdJob(null)}
                    className="h-10 rounded-full border border-[#27272a] px-5 text-sm font-medium text-[#fafafa] transition hover:border-white/20 hover:bg-white/5"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setJdJob(null);
                      openApply(jdJob);
                    }}
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-[#2563eb] px-6 text-sm font-semibold text-white transition hover:bg-[#1d4ed8] hover:shadow-[0_0_20px_rgba(37,99,235,0.3)]"
                  >
                    Apply now
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Apply modal */}
      <AnimatePresence>
        {applyJob && (
          <motion.div
            className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <button
              type="button"
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              aria-label="Close apply form"
              onClick={closeApply}
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${baseId}-apply-title`}
              initial={{ opacity: 0, y: 48 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 32 }}
              transition={{ type: "spring", damping: 24, stiffness: 280 }}
              className="relative z-10 flex max-h-[min(92vh,920px)] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-[#27272a] bg-[#121214] shadow-2xl sm:max-w-xl sm:rounded-3xl"
            >
              <div className="flex items-center justify-between border-b border-[#27272a] bg-[#09090b] px-6 py-4">
                <div>
                  <h3 id={`${baseId}-apply-title`} className="font-display text-lg font-bold text-[#fafafa]">Apply</h3>
                  <p className="text-xs text-[#a1a1aa]">Fields marked * are required</p>
                </div>
                <button
                  type="button"
                  aria-label="Close apply dialog"
                  disabled={submitting}
                  onClick={closeApply}
                  className="rounded-lg p-2 text-[#a1a1aa] transition hover:bg-white/10 hover:text-[#fafafa] disabled:opacity-40"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <form onSubmit={onApplySubmit} className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-0 pt-5">
                {/* Honeypot */}
                <div className="absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0" aria-hidden>
                  <label htmlFor={`${baseId}-hp`}>Company website</label>
                  <input id={`${baseId}-hp`} name="company_site" type="text" tabIndex={-1} autoComplete="off" />
                </div>

                {formError && (
                  <div role="alert" className="mb-4 rounded-xl border border-[#ef4444]/40 bg-[#ef4444]/10 px-3.5 py-2.5 text-sm text-red-200">
                    {formError}
                  </div>
                )}

                <div className="space-y-4">
                  <div>
                    <label className="text-xs font-medium text-[#a1a1aa]">Role *</label>
                    <input
                      name="role_display"
                      readOnly
                      value={applyJob.title}
                      className={`${INPUT_CLASS} text-[#d4d4d8] opacity-90`}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-[#a1a1aa]">Full name *</label>
                    <input
                      required
                      name="full_name"
                      value={form.full_name}
                      onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="text-xs font-medium text-[#a1a1aa]">Email *</label>
                      <input
                        required
                        type="email"
                        name="email"
                        value={form.email}
                        onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-[#a1a1aa]">Phone *</label>
                      <input
                        required
                        name="phone"
                        value={form.phone}
                        onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-[#a1a1aa]">Professional experience *</label>
                    <textarea
                      required
                      minLength={20}
                      name="experience"
                      rows={3}
                      value={form.experience}
                      onChange={(e) => setForm((f) => ({ ...f, experience: e.target.value }))}
                      placeholder="Roles, skills, key achievements…"
                      className={`${INPUT_CLASS} resize-y`}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-[#a1a1aa]">Notice period *</label>
                    <input
                      required
                      name="notice_period"
                      value={form.notice_period}
                      onChange={(e) => setForm((f) => ({ ...f, notice_period: e.target.value }))}
                      placeholder="e.g. 30 days, Immediate"
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="text-xs font-medium text-[#a1a1aa]">Current salary (optional)</label>
                      <input
                        name="current_salary"
                        value={form.current_salary}
                        onChange={(e) => setForm((f) => ({ ...f, current_salary: e.target.value }))}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-[#a1a1aa]">Expected salary (optional)</label>
                      <input
                        name="expected_salary"
                        value={form.expected_salary}
                        onChange={(e) => setForm((f) => ({ ...f, expected_salary: e.target.value }))}
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-[#a1a1aa]">Location *</label>
                    <input
                      required
                      name="location"
                      value={form.location}
                      onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label className="flex items-center gap-2 text-xs font-medium text-[#a1a1aa]">
                      <FileText className="h-3.5 w-3.5 text-[#2563eb]" />
                      Resume * (PDF, DOC, DOCX — max 5MB)
                    </label>
                    <input
                      required
                      name="resume"
                      type="file"
                      accept=".pdf,.doc,.docx"
                      onChange={(e) => {
                        const file = e.currentTarget.files?.[0] ?? null;
                        setResumeName(file?.name ?? "");
                      }}
                      className="mt-2 w-full rounded-xl border border-[#27272a] bg-[#09090b] p-2 text-sm text-[#d4d4d8] file:mr-3 file:rounded-full file:border-0 file:bg-[#2563eb] file:px-4 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-[#1d4ed8]"
                    />
                    <div className="mt-1.5 text-xs text-[#a1a1aa]">
                      {resumeName ? `Selected: ${resumeName}` : "Choose from Files on iPhone/iCloud/Drive."}
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#27272a] bg-[#09090b] px-3.5 py-3 text-xs text-[#d4d4d8]">
                    <input
                      type="checkbox"
                      checked={form.consent}
                      onChange={(e) => setForm((f) => ({ ...f, consent: e.target.checked }))}
                      className="mt-0.5 h-4 w-4 rounded border-[#3f3f46] bg-[#121214]"
                    />
                    <span>
                      I agree that my details and resume may be processed for this recruitment in line with applicable
                      privacy laws. *
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#27272a] bg-[#09090b] px-3.5 py-3 text-xs text-[#a1a1aa]">
                    <input
                      type="checkbox"
                      checked={form.whatsapp_opt_in}
                      onChange={(e) => setForm((f) => ({ ...f, whatsapp_opt_in: e.target.checked }))}
                      className="mt-0.5 h-4 w-4 rounded border-[#3f3f46] bg-[#121214]"
                    />
                    <span>
                      Optional: Send me interview updates &amp; reminders on WhatsApp (reply STOP anytime to opt out).
                    </span>
                  </label>
                </div>

                <div className="sticky bottom-0 -mx-6 mt-6 flex justify-end gap-2.5 border-t border-[#27272a] bg-[#09090b] px-6 py-4">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={closeApply}
                    className="h-10 rounded-full border border-[#27272a] px-5 text-sm font-medium text-[#fafafa] transition hover:border-white/20 hover:bg-white/5 disabled:opacity-40"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !form.consent}
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-[#2563eb] px-6 text-sm font-semibold text-white transition hover:bg-[#1d4ed8] hover:shadow-[0_0_20px_rgba(37,99,235,0.3)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {submitting ? (
                      <>
                        <Clock className="h-4 w-4 animate-pulse" />
                        Submitting…
                      </>
                    ) : (
                      <>
                        <Send className="h-4 w-4" />
                        Submit application
                      </>
                    )}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
