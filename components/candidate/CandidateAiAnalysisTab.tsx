"use client";

import React from "react";
import { Loader2, ShieldCheck, Sparkles } from "lucide-react";
import type { AiResumeAnalysis } from "@/components/candidate/profileTypes";

export default function CandidateAiAnalysisTab({
  analysis,
  analyzing,
  canAnalyze,
  error,
  onRunAnalysis,
}: {
  analysis: AiResumeAnalysis | null;
  analyzing: boolean;
  canAnalyze: boolean;
  error?: string | null;
  onRunAnalysis: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">AI Resume Analysis</h3>
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:text-emerald-300">
            <ShieldCheck className="h-3 w-3" aria-hidden />
            PII redacted before AI
          </span>
        </div>

        {!analysis && canAnalyze ? (
          <button
            type="button"
            disabled={analyzing}
            onClick={onRunAnalysis}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-50"
          >
            {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Sparkles className="h-3.5 w-3.5" aria-hidden />}
            {analyzing ? "Analyzing…" : "Run AI Analysis"}
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/30 dark:text-rose-300" role="alert">
          {error}
        </div>
      ) : null}

      {!analysis ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/30 dark:text-slate-400">
          No AI analysis saved yet. Names, emails, phone numbers, URLs, addresses, and dates of birth are stripped before calling the AI model.
        </div>
      ) : (
        <div className="space-y-4">
          {analysis.summary ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-950/30">
              <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Anonymized Summary
              </h4>
              <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200">{analysis.summary}</p>
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900/60">
                <h4 className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Detected Skills
                </h4>
                {!analysis.skills || analysis.skills.length === 0 ? (
                  <p className="text-xs text-slate-500">No skills extracted.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {analysis.skills.map((skill, i) => (
                      <span
                        key={`${skill}-${i}`}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900/60">
                <h4 className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Career Gaps (&gt; 3 months)
                </h4>
                {!analysis.gaps || analysis.gaps.length === 0 ? (
                  <p className="text-xs text-slate-500">No significant career gaps detected.</p>
                ) : (
                  <ul className="space-y-2">
                    {analysis.gaps.map((gap, i) => (
                      <li
                        key={i}
                        className="rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-xs dark:border-rose-900/50 dark:bg-rose-950/30"
                      >
                        <div className="font-semibold text-rose-700 dark:text-rose-300">
                          {gap.startDate} to {gap.endDate}
                        </div>
                        {gap.reason ? (
                          <div className="mt-0.5 text-rose-600 dark:text-rose-400">Reason: {gap.reason}</div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900/60">
              <h4 className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Tech Experience Breakdown
              </h4>
              {!analysis.experience_breakdown || analysis.experience_breakdown.length === 0 ? (
                <p className="text-xs text-slate-500">No specific technologies mapped.</p>
              ) : (
                <ul className="space-y-2">
                  {analysis.experience_breakdown.map((tech, i) => (
                    <li
                      key={`${tech.technology}-${i}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-800/50"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                          {tech.technology}
                        </span>
                        {tech.is_it ? (
                          <span className="rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-[#0f766e] dark:bg-teal-900/50 dark:text-teal-300">
                            IT
                          </span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5 text-slate-600 dark:text-slate-400">
                        <span>{tech.years} yrs</span>
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                          <div
                            className="h-full bg-[#0f766e]"
                            style={{ width: `${Math.min(100, Math.max(0, tech.percentage_proficiency || 0))}%` }}
                          />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
