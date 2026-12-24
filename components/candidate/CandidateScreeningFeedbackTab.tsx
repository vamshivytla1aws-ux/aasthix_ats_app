"use client";

import React from "react";
import { formatDateTimeIST, type DispositionFeedbackItem, type InterviewRubricItem, type ScreeningEvaluation } from "@/components/candidate/profileTypes";

export default function CandidateScreeningFeedbackTab({
  screeningEvaluation,
  interviewRubricFeedback,
  dispositionFeedback,
}: {
  screeningEvaluation?: ScreeningEvaluation | null;
  interviewRubricFeedback?: InterviewRubricItem[];
  dispositionFeedback?: DispositionFeedbackItem[];
}) {
  const rubricRaw = interviewRubricFeedback ?? [];
  const rubric = rubricRaw.filter(
    (row) =>
      row.asked ||
      (row.notes && row.notes.trim() !== "") ||
      (row.rating != null && row.rating >= 1 && row.rating <= 5)
  );
  const ratedOnly = rubricRaw.filter((r) => r.rating != null && r.rating >= 1 && r.rating <= 5);
  const scorecardAvg =
    ratedOnly.length > 0 ? ratedOnly.reduce((s, r) => s + (r.rating || 0), 0) / ratedOnly.length : null;
  const dispositions = dispositionFeedback ?? [];

  if (!screeningEvaluation && rubric.length === 0 && dispositions.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-12 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/30 dark:text-slate-400">
        No screening evaluation, interview rubric ratings, or disposition feedback recorded yet.
      </div>
    );
  }

  return (
    <div className="space-y-6 text-sm text-slate-700 dark:text-slate-200">
      {screeningEvaluation ? (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Screening Evaluation
              </h3>
              {screeningEvaluation.job_title ? (
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{screeningEvaluation.job_title}</p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                {screeningEvaluation.status}
              </span>
              <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 font-semibold text-[#0f766e] dark:border-teal-800/60 dark:bg-teal-950/40 dark:text-teal-300">
                Score: {screeningEvaluation.score ?? "Pending"} / 100
              </span>
              {screeningEvaluation.quality_flag ? (
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300">
                  {screeningEvaluation.quality_flag}
                </span>
              ) : null}
            </div>
          </div>

          {screeningEvaluation.feedback ? (
            <p className="whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-200">{screeningEvaluation.feedback}</p>
          ) : null}
          {screeningEvaluation.strengths ? (
            <p className="text-xs text-emerald-700 dark:text-emerald-300">
              <span className="font-semibold">Strengths: </span>
              {screeningEvaluation.strengths}
            </p>
          ) : null}
          {screeningEvaluation.weaknesses ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              <span className="font-semibold">Gaps: </span>
              {screeningEvaluation.weaknesses}
            </p>
          ) : null}

          {screeningEvaluation.answers.length > 0 ? (
            <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
              <div className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-400">
                Submitted Answers ({screeningEvaluation.answers.length})
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {screeningEvaluation.answers.map((a, idx) => (
                  <div key={a.question_id} className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/40">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                      Q{idx + 1} [{a.question_type}]
                    </div>
                    <div className="mt-0.5 text-slate-700 dark:text-slate-300">{a.question_text}</div>
                    <div className="mt-1 whitespace-pre-wrap text-slate-600 dark:text-slate-400">
                      {a.answer_text || "—"}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {scorecardAvg != null ? (
        <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-3 text-sm dark:border-teal-800/60 dark:bg-teal-950/30">
          <span className="font-semibold text-[#0d3b38] dark:text-teal-200">Interview rubric average: </span>
          <span className="font-bold text-[#0f766e] dark:text-teal-300">{scorecardAvg.toFixed(1)} / 5</span>
          <span className="ml-1 text-xs text-teal-800/80 dark:text-teal-300/80">({ratedOnly.length} scored)</span>
        </div>
      ) : null}

      {rubric.length > 0 ? (
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Interview Scorecard
          </h3>
          <ul className="space-y-2.5">
            {rubric.map((row) => (
              <li
                key={row.question_id}
                className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900/50"
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {row.category}
                </div>
                <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{row.question}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  {row.rating != null && row.rating >= 1 ? (
                    <span className="rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 font-semibold text-[#0f766e] dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300">
                      {row.rating}/5
                    </span>
                  ) : null}
                  {row.asked ? (
                    <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      Asked
                    </span>
                  ) : null}
                  {row.notes ? (
                    <span className="whitespace-pre-wrap text-slate-700 dark:text-slate-300">{row.notes}</span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {dispositions.length > 0 ? (
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Disposition & Outcomes
          </h3>
          <ul className="space-y-2">
            {dispositions.map((d) => (
              <li key={d.id} className="rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-900/50">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{d.label}</span>
                  <span className="text-[11px] text-slate-400 dark:text-slate-500">{formatDateTimeIST(d.created_at)}</span>
                </div>
                {d.job_title ? <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{d.job_title}</div> : null}
                {d.notes ? <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600 dark:text-slate-300">{d.notes}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
