"use client";

import React, { useEffect, useState } from "react";
import useSWR from "swr";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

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
}: {
  applicationId: number;
  jobId?: number | null;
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
    setFeedback(null);
  }, [applicationId]);

  if (!jobId) return null;
  if (isLoading) {
    return <div className="rounded-xl bg-slate-50 p-4 text-xs text-slate-500">Loading scorecard template…</div>;
  }
  if (error) {
    return <div className="rounded-xl bg-rose-50 p-4 text-xs text-rose-700">Scorecard template unavailable.</div>;
  }
  if (!data?.enabled) {
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
        Structured interview scorecards are currently disabled. Enable <code className="rounded bg-slate-200 px-1">CALIBRATION_V3_ENABLED=true</code> to submit competency ratings.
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
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        application_id: applicationId,
        round_label: roundLabel.trim() || null,
        overall_recommendation: recommendation,
        scorecard: {
          competencies: competencies.map((c) => ({
            key: c.key,
            label: c.label,
            weight: c.weight ?? 0,
            score: ratings[c.key] ?? 0,
            note: (notes[c.key] || "").trim(),
          })),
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
        setFeedback({ text: "Scorecards are disabled in this environment.", tone: "warning" });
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
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900">Interview Scorecard</div>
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
            placeholder="e.g., Technical Round 1"
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
          />
        </label>
        <label className="text-xs">
          <span className="font-medium text-slate-600">Recommendation</span>
          <select
            value={recommendation}
            onChange={(e) => setRecommendation(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
          >
            {RECOMMENDATIONS.map((r) => (
              <option key={r.value} value={r.value}>{r.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="space-y-2">
        {competencies.map((c) => (
          <div key={c.key} className="rounded-lg border border-slate-200 bg-white p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">
                {c.label}{c.weight ? ` (${c.weight}%)` : ""}
              </span>
              <div className="flex gap-1">
                {scale.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRatings((prev) => ({ ...prev, [c.key]: prev[c.key] === n ? 0 : n }))}
                    className={`h-6 w-6 rounded text-xs font-semibold ${
                      ratings[c.key] === n
                        ? "bg-indigo-600 text-white"
                        : "border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <input
              value={notes[c.key] || ""}
              onChange={(e) => setNotes((prev) => ({ ...prev, [c.key]: e.target.value }))}
              placeholder="Evidence / note (optional)"
              className="mt-1.5 w-full rounded border border-slate-200 px-2 py-1 text-xs"
            />
          </div>
        ))}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void submitScorecard()}
          className={UI.primaryButton + " py-1.5 text-xs"}
        >
          {saving ? "Saving…" : "Submit scorecard"}
        </button>
      </div>
    </div>
  );
}
