"use client";

import React from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { stageBadgeClass, type SimilarJobMatch } from "@/components/candidate/profileTypes";

export default function CandidateSimilarJobsTab({
  matches,
  canAddToJob,
  onAddToJob,
}: {
  matches: SimilarJobMatch[];
  canAddToJob: boolean;
  onAddToJob: () => void;
}) {
  if (matches.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/30 dark:text-slate-400">
        <p>No similar job matches yet. Run job matching or generate resume embeddings to surface recommended roles.</p>
        <Link href="/jobs" className="mt-3 inline-flex font-semibold text-[#0f766e] hover:underline dark:text-teal-400">
          Browse jobs →
        </Link>
      </div>
    );
  }

  return (
    <ul className="divide-y divide-slate-200 dark:divide-slate-700">
      {matches.map((m) => (
        <li key={m.job_id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0">
          <div className="min-w-0">
            <Link
              href={`/jobs/${m.job_id}`}
              className="font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
            >
              {m.title}
            </Link>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {[m.company, m.location].filter(Boolean).join(" · ") || "—"}
            </div>
            {m.already_applied ? (
              <span
                className={`mt-1.5 inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${stageBadgeClass(
                  m.application_stage
                )}`}
              >
                Applied{m.application_stage ? ` · ${m.application_stage}` : ""}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-xs font-semibold text-[#0f766e] dark:border-teal-800/60 dark:bg-teal-950/40 dark:text-teal-300">
              Match {m.match_score}%
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-slate-400 dark:text-slate-500">
                {m.match_source === "embedding" ? "Semantic match" : "Saved match"}
              </span>
              {!m.already_applied && canAddToJob ? (
                <button
                  type="button"
                  onClick={onAddToJob}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Plus className="h-3 w-3" aria-hidden />
                  Add to job
                </button>
              ) : null}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
