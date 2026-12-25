"use client";

import React, { useEffect, useState } from "react";
import useSWR from "swr";
import { Lock } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";

type CompetencyDef = {
  key: string;
  label: string;
  weight?: number;
};

type TemplateResponse = {
  enabled: boolean;
  operation_status?: string;
  template: {
    job_id: number;
    template: {
      competencies?: CompetencyDef[];
      rubric_scale?: number[];
    };
    source?: "default" | "saved";
  } | null;
};

const RECOMMENDATIONS = [
  { value: "strong_hire", label: "Strong hire" },
  { value: "hire", label: "Hire" },
  { value: "hold", label: "Hold" },
  { value: "reject", label: "Reject" },
] as const;

export default function InterviewScorecardPanel({
  applicationId,
  jobId,
  canEdit = true,
}: {
  applicationId: number;
  jobId?: number | null;
  canEdit?: boolean;
}) {
  const swrKey = jobId ? `/api/interviews/scorecard-template?job_id=${encodeURIComponent(String(jobId))}` : null;
  const { data, error, isLoading } = useSWR<TemplateResponse>(swrKey, dashboardFetcher, {
    revalidateOnFocus: false,
  });
  const [roundLabel, setRoundLabel] = useState("");
  const [recommendation, setRecommendation] = useState<string>("hire");
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: "success" | "warning" | "error" } | null>(null);

  useEffect(() => {
    setRatings({});
    setNotes({});
    setRoundLabel("");
    setRecommendation("hire");
    setFeedback(null);
  }, [applicationId]);

  if (!jobId) return null;
  if (isLoading) {
    return <div className="rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4 text-xs text-slate-500">Loading scorecard template…</div>;
  }
  if (error) {
    return <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700" role="alert">Scorecard template unavailable.</div>;
  }
  if (!data?.enabled) {
    return (
      <div className="rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4 text-xs text-slate-600">
        Structured interview scorecards are currently disabled in this workspace.
      </div>
    );
  }

  const competencies = data.template?.template?.competencies ?? [
    { key: "technical_depth", label: "Technical depth", weight: 35 },
    { key: "problem_solving", label: "Problem solving", weight: 25 },
    { key: "communication", label: "Communication", weight: 20 },
    { key: "ownership", label: "Ownership", weight: 20 },
  ];
  const scale = data.template?.template?.rubric_scale ?? [1, 2, 3, 4, 5];

  async function submitScorecard() {
    if (!canEdit) return;
    const ratedEntries = competencies
      .filter((c) => typeof ratings[c.key] === "number" && ratings[c.key] > 0)
      .map((c) => ({
        key: c.key,
        label: c.label,
        weight: c.weight ?? 0,
        score: ratings[c.key],
        note: (notes[c.key] || "").trim(),
      }));

    if (ratedEntries.length === 0) {
      setFeedback({ text: "Rate at least one competency before submitting.", tone: "error" });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        application_id: applicationId,
        round_label: roundLabel.trim() || null,
        overall_recommendation: recommendation,
        scorecard: {
          competencies: ratedEntries,
        },
      };
      const res = await apiFetchJson<{
        enabled: boolean;
        operation_status: "success" | "partial" | "blocked";
        rubric_completeness?: number;
        warnings?: string[];
      }>("/api/interviews/scorecard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.enabled) {
        setFeedback({ text: "Structured interview scorecards are currently disabled in this workspace.", tone: "warning" });
        return;
      }
      const warn = res.warnings?.length ? ` (${res.warnings.join("; ")})` : "";
      setFeedback({
        text: `Scorecard saved — completeness ${res.rubric_completeness ?? 0}%${warn}`,
        tone: res.operation_status === "partial" ? "warning" : "success",
      });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Could not save scorecard.", tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#0d3b38]">
          Interview Scorecard
          {!canEdit ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600">
              <Lock className="h-2.5 w-2.5" /> Read-only
            </span>
          ) : null}
        </div>
        <span className="text-[11px] text-slate-500">
          {data.template?.source === "saved" ? "Custom job rubric" : "Default rubric"}
        </span>
      </div>
      {feedback ? (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className={`rounded-lg px-3 py-2 text-xs font-medium ${
            feedback.tone === "error"
              ? "bg-rose-50 text-rose-700"
              : feedback.tone === "warning"
                ? "bg-amber-50 text-amber-800"
                : "bg-emerald-50 text-emerald-700"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs">
          <span className="font-medium text-slate-600">Round label</span>
          <input
            value={roundLabel}
            onChange={(e) => setRoundLabel(e.target.value)}
            disabled={!canEdit}
            placeholder="e.g., Technical Round 1"
            className="mt-1 w-full rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-xs focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:bg-slate-100 disabled:text-slate-500"
          />
        </label>
        <label className="text-xs">
          <span className="font-medium text-slate-600">Recommendation</span>
          <select
            value={recommendation}
            onChange={(e) => setRecommendation(e.target.value)}
            disabled={!canEdit}
            className="mt-1 w-full rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-xs focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:bg-slate-100 disabled:text-slate-500"
          >
            {RECOMMENDATIONS.map((r) => (
              <option key={r.value} value={r.value}>{r.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="space-y-2">
        {competencies.map((c) => (
          <div key={c.key} className="rounded-lg border border-[#e2e8f0] bg-white p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">
                {c.label}{c.weight ? ` (${c.weight}%)` : ""}
              </span>
              <div className="flex gap-1" role="group" aria-label={`Rating for ${c.label}`}>
                {scale.map((n) => {
                  const selected = ratings[c.key] === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      disabled={!canEdit}
                      aria-pressed={selected}
                      aria-label={`${c.label}: ${n} out of ${scale[scale.length - 1]}`}
                      onClick={() =>
                        setRatings((prev) => {
                          const next = { ...prev };
                          if (selected) delete next[c.key];
                          else next[c.key] = n;
                          return next;
                        })
                      }
                      className={`h-7 w-7 rounded-md text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0f766e] disabled:cursor-not-allowed disabled:opacity-60 ${
                        selected
                          ? "bg-[#0f766e] text-white"
                          : "border border-[#e2e8f0] bg-[#f5f7f6] text-slate-700 hover:bg-teal-50 hover:text-[#0f766e]"
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            </div>
            <input
              value={notes[c.key] || ""}
              onChange={(e) => setNotes((prev) => ({ ...prev, [c.key]: e.target.value }))}
              disabled={!canEdit}
              aria-label={`Evidence note for ${c.label}`}
              placeholder="Evidence / note (optional)"
              className="mt-1.5 w-full rounded border border-[#e2e8f0] px-2 py-1 text-xs focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e] disabled:bg-slate-100 disabled:text-slate-500"
            />
          </div>
        ))}
      </div>
      {canEdit ? (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void submitScorecard()}
            className="rounded-lg bg-[#0f766e] px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-50"
          >
            {saving ? "Saving…" : "Submit scorecard"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
