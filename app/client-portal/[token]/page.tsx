"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { AlertCircle, Briefcase, Building2, CheckCircle2, Clock, ShieldCheck } from "lucide-react";

type Submission = {
  application_id: number;
  stage: string;
  job_title: string;
  candidate_name: string;
  candidate_location?: string | null;
  candidate_skills?: string | null;
  client_decision?: "shortlist" | "hold" | "reject" | null;
  client_comment?: string | null;
};

type OpenRole = {
  id: number;
  title: string;
  location?: string | null;
  status?: string | null;
  employment_type?: string | null;
  open_positions?: number | null;
};

type PortalData = {
  client_name: string;
  label: string;
  expires_at: string;
  privacy_mode?: string;
  jobs: OpenRole[];
  submissions: Submission[];
};

export default function ClientPortalPublicPage() {
  const params = useParams<{ token: string }>();
  const token = String(params?.token || "");
  const [data, setData] = useState<PortalData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewerName, setReviewerName] = useState("");
  const [comments, setComments] = useState<Record<number, string>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "success" | "error" } | null>(null);

  async function load() {
    setError(null);
    try {
      const res = await fetch(`/api/client-portal/${encodeURIComponent(token)}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error || "Portal link is invalid, revoked, or expired.");
        return;
      }
      setData(json as PortalData);
    } catch {
      setError("Could not reach the portal server. Please retry.");
    }
  }

  useEffect(() => {
    if (token) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function submitDecision(appId: number, decision: "shortlist" | "hold" | "reject") {
    setSavingId(appId);
    setNotice(null);
    try {
      const res = await fetch(`/api/client-portal/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          application_id: appId,
          decision,
          comment: comments[appId] || "",
          reviewer_name: reviewerName.trim(),
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setNotice({ text: json?.error || "Could not submit feedback.", tone: "error" });
        return;
      }
      setNotice({ text: "Feedback submitted. Thank you!", tone: "success" });
      await load();
    } catch {
      setNotice({ text: "Network error while saving feedback. Please retry.", tone: "error" });
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="min-h-screen bg-[#f5f7f6] text-slate-900">
      <header className="bg-[#0d3b38] px-4 py-6 text-white shadow-sm">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-teal-200">
              <Building2 className="h-4 w-4" />
              <span className="text-xs font-semibold uppercase tracking-wider">Aasthix Talent · Client Review Portal</span>
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">
              {data ? data.client_name : "Candidate Review"}
            </h1>
            {data ? (
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-teal-100/80">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" />
                  {data.label} · Active until {new Date(data.expires_at).toLocaleDateString("en-IN")}
                </span>
              </p>
            ) : null}
          </div>
          {data ? (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-teal-50">
              <ShieldCheck className="h-3.5 w-3.5" />
              Candidate identities masked
            </div>
          ) : null}
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 py-8">
        {error ? (
          <div className="rounded-2xl border border-rose-200 bg-white p-6 shadow-sm">
            <div className="flex items-center gap-2 text-sm font-semibold text-rose-700">
              <AlertCircle className="h-4 w-4" />
              {error}
            </div>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-4 rounded-xl bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59]"
            >
              Retry
            </button>
          </div>
        ) : !data ? (
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="h-6 w-52 animate-pulse rounded bg-slate-200" />
            <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="w-full max-w-sm">
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Your Name (optional)
                  </label>
                  <input
                    value={reviewerName}
                    onChange={(e) => setReviewerName(e.target.value)}
                    placeholder="Hiring Manager name"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20"
                  />
                </div>
                <p className="text-xs text-slate-500">
                  Showing active roles and reviewable candidates only. No emails, phone numbers, or resumes are shared.
                </p>
              </div>
            </div>

            {notice ? (
              <div
                className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium ${
                  notice.tone === "success"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-rose-200 bg-rose-50 text-rose-800"
                }`}
              >
                {notice.tone === "success" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                )}
                {notice.text}
              </div>
            ) : null}

            {/* Open Roles Section (previously fetched and ignored) */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Briefcase className="h-4 w-4 text-[#0f766e]" />
                Open Roles ({data.jobs.length})
              </div>
              {data.jobs.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {data.jobs.map((job) => (
                    <div
                      key={job.id}
                      className="rounded-xl border border-[#0f766e]/20 bg-[#e6f4f1] px-3 py-2 text-xs"
                    >
                      <div className="font-bold text-[#0d3b38]">{job.title}</div>
                      <div className="text-[#0f766e]">
                        {[
                          job.location,
                          job.employment_type,
                          job.open_positions ? `${job.open_positions} opening(s)` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "Active role"}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-slate-500">No active open roles right now.</p>
              )}
            </section>

            {/* Submitted Candidates */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-sm font-bold text-slate-900">
                Submitted Candidates ({data.submissions.length})
              </h2>
              <div className="mt-4 space-y-3">
                {data.submissions.map((sub) => {
                  const skills = (sub.candidate_skills || "")
                    .split(/[,;|]/)
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .slice(0, 8);
                  return (
                    <div
                      key={sub.application_id}
                      className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-slate-900">{sub.candidate_name}</div>
                          <div className="mt-0.5 text-xs text-slate-600">
                            {sub.job_title}
                            {sub.candidate_location ? ` · ${sub.candidate_location}` : ""} · Stage:{" "}
                            <span className="font-semibold text-[#0f766e]">{sub.stage}</span>
                          </div>
                        </div>
                        {sub.client_decision ? (
                          <span
                            className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${
                              sub.client_decision === "shortlist"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : sub.client_decision === "hold"
                                  ? "border-amber-200 bg-amber-50 text-amber-800"
                                  : "border-rose-200 bg-rose-50 text-rose-800"
                            }`}
                          >
                            Your decision: {sub.client_decision}
                          </span>
                        ) : null}
                      </div>

                      {skills.length > 0 ? (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {skills.map((sk) => (
                            <span
                              key={sk}
                              className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                            >
                              {sk}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          value={comments[sub.application_id] ?? sub.client_comment ?? ""}
                          onChange={(e) =>
                            setComments((prev) => ({ ...prev, [sub.application_id]: e.target.value }))
                          }
                          placeholder="Add review note (optional)"
                          className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-[#0f766e]"
                        />
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            disabled={savingId === sub.application_id}
                            onClick={() => void submitDecision(sub.application_id, "shortlist")}
                            className="rounded-xl bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-60"
                          >
                            Shortlist
                          </button>
                          <button
                            type="button"
                            disabled={savingId === sub.application_id}
                            onClick={() => void submitDecision(sub.application_id, "hold")}
                            className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-60"
                          >
                            Hold
                          </button>
                          <button
                            type="button"
                            disabled={savingId === sub.application_id}
                            onClick={() => void submitDecision(sub.application_id, "reject")}
                            className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {data.submissions.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500">
                    No active candidates have been submitted for review yet.
                  </p>
                ) : null}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
