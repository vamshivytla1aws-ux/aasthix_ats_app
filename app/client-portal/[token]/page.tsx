"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { CheckCircle2, Clock, Building2 } from "lucide-react";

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

type PortalData = {
  client_name: string;
  label: string;
  expires_at: string;
  jobs: Array<{ id: number; title: string; location: string; status: string; employment_type?: string }>;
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
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setError(null);
    const res = await fetch(`/api/client-portal/${encodeURIComponent(token)}`, { cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json?.error || "Portal link is invalid or expired.");
      return;
    }
    setData(json as PortalData);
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
        setNotice(json?.error || "Could not submit feedback.");
        return;
      }
      setNotice("Feedback submitted. Thank you!");
      await load();
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2 text-indigo-700">
            <Building2 className="h-5 w-5" />
            <span className="text-xs font-semibold uppercase tracking-wider">Aasthix Client Portal</span>
          </div>
          {error ? (
            <p className="mt-3 text-sm text-rose-600">{error}</p>
          ) : !data ? (
            <p className="mt-3 text-sm text-slate-500">Loading portal…</p>
          ) : (
            <>
              <h1 className="mt-2 text-2xl font-semibold text-slate-900">{data.client_name}</h1>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
                <Clock className="h-3.5 w-3.5" />
                {data.label} · Link active until {new Date(data.expires_at).toLocaleDateString("en-IN")}
              </p>
              <div className="mt-4 max-w-sm">
                <label className="mb-1 block text-xs font-medium text-slate-600">Your name (optional)</label>
                <input
                  value={reviewerName}
                  onChange={(e) => setReviewerName(e.target.value)}
                  placeholder="Hiring Manager name"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </>
          )}
        </div>

        {notice ? (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            <CheckCircle2 className="h-4 w-4" />
            {notice}
          </div>
        ) : null}

        {data ? (
          <>
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="text-base font-semibold text-slate-900">Submitted candidates ({data.submissions.length})</h2>
              <div className="mt-4 space-y-4">
                {data.submissions.map((sub) => (
                  <div key={sub.application_id} className="rounded-xl border border-slate-200 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-slate-900">{sub.candidate_name}</div>
                        <div className="text-xs text-slate-500">
                          {sub.job_title}
                          {sub.candidate_location ? ` · ${sub.candidate_location}` : ""} · Stage: {sub.stage}
                        </div>
                      </div>
                      {sub.client_decision ? (
                        <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold capitalize text-indigo-700">
                          Your decision: {sub.client_decision}
                        </span>
                      ) : null}
                    </div>
                    {sub.candidate_skills ? (
                      <div className="mt-2 text-xs text-slate-600">
                        <strong>Skills:</strong> {sub.candidate_skills}
                      </div>
                    ) : null}
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                      <input
                        value={comments[sub.application_id] ?? sub.client_comment ?? ""}
                        onChange={(e) =>
                          setComments((prev) => ({ ...prev, [sub.application_id]: e.target.value }))
                        }
                        placeholder="Add review note (optional)"
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                      />
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={savingId === sub.application_id}
                          onClick={() => void submitDecision(sub.application_id, "shortlist")}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          Shortlist
                        </button>
                        <button
                          type="button"
                          disabled={savingId === sub.application_id}
                          onClick={() => void submitDecision(sub.application_id, "hold")}
                          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                        >
                          Hold
                        </button>
                        <button
                          type="button"
                          disabled={savingId === sub.application_id}
                          onClick={() => void submitDecision(sub.application_id, "reject")}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
                {data.submissions.length === 0 ? (
                  <p className="text-sm text-slate-500">No candidates have been submitted for review yet.</p>
                ) : null}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}
