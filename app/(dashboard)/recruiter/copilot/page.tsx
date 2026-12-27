"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Briefcase, Calendar, Sparkles, UserX } from "lucide-react";
import AccessGate from "@/components/AccessGate";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";

type StuckRow = {
  id: number;
  stage: string;
  updated_at: string;
  full_name: string;
  job_title: string;
  job_id: number;
};

type ThinJob = { id: number; title: string; company: string; app_count: number };

type Rediscovery = { job_id: number; job_title: string; strong_matches: number };

type SilverMedalist = {
  candidate_id: number;
  full_name: string;
  last_job_id: number;
  last_job_title: string;
  last_reason: string;
  score_hint: number;
  updated_at: string;
};

export default function RecruiterCopilotPage() {
  const [data, setData] = useState<{
    stuck_candidates: StuckRow[];
    open_jobs_low_pipeline: ThinJob[];
    rediscovery: Rediscovery[];
    silver_medalists?: SilverMedalist[];
    interviews_today: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetchJson<{
          stuck_candidates: StuckRow[];
          open_jobs_low_pipeline: ThinJob[];
          rediscovery: Rediscovery[];
          silver_medalists?: SilverMedalist[];
          interviews_today: number;
        }>("/api/recruiter/copilot");
        setData(res);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "Failed to load copilot");
      }
    })();
  }, []);

  return (
    <AccessGate permissionKey="jobs.view">
      <div className={["space-y-6", UI.pageShell].join(" ")}>
        <div className="rounded-2xl border border-[#0d3b38] bg-[#0d3b38] p-6 text-white shadow-sm">
          <div className="flex items-center gap-3">
            <Sparkles className="h-8 w-8 shrink-0 text-teal-200" />
            <div>
              <h1 className="text-2xl font-bold">Recruiter Copilot</h1>
              <p className="mt-1 text-sm text-teal-100/90">
                Daily priorities: stuck candidates, thin pipelines, and strong matches already in your database.
              </p>
            </div>
          </div>
        </div>

        {error ? (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            {error}
          </div>
        ) : null}

        {!data ? (
          <div role="status" className="rounded-2xl border border-[#e2e8f0] bg-white p-8 text-center text-slate-500">
            Loading assistant…
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#e2e8f0] bg-white p-5 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0d3b38]">
                <Calendar className="h-4 w-4 text-[#0f766e]" />
                Interviews today (IST)
              </div>
              <div className="mt-3 text-3xl font-bold text-[#0d3b38]">{data.interviews_today}</div>
              <Link href="/interviews?preset=today" className="mt-2 inline-block text-xs font-semibold text-[#0f766e] hover:underline">
                Open today’s interviews →
              </Link>
            </div>

            <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                <UserX className="h-4 w-4" />
                Stuck in pipeline (&gt;7 days no update)
              </div>
              <ul className="mt-3 max-h-64 space-y-2 overflow-y-auto text-sm">
                {data.stuck_candidates.length === 0 ? (
                  <li className="text-slate-600">None — great job keeping momentum.</li>
                ) : (
                  data.stuck_candidates.map((s) => (
                    <li
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-100 bg-white px-3 py-2"
                    >
                      <span className="font-medium text-slate-900">{s.full_name}</span>
                      <span className="text-xs text-slate-500">
                        {s.job_title} · {s.stage}
                      </span>
                      <Link href={`/pipeline?job=${s.job_id}`} className="text-xs font-semibold text-[#0f766e] hover:underline">
                        Pipeline
                      </Link>
                    </li>
                  ))
                )}
              </ul>
            </div>

            <div className="rounded-2xl border border-[#e2e8f0] bg-white p-5 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0d3b38]">
                <Briefcase className="h-4 w-4 text-[#0f766e]" />
                Open roles — thin pipeline
              </div>
              <p className="mt-1 text-xs text-slate-500">Fewer than 3 applications — time to source or widen reach.</p>
              <ul className="mt-3 space-y-2 text-sm">
                {data.open_jobs_low_pipeline.length === 0 ? (
                  <li className="text-slate-500">All tracked roles have healthy volume.</li>
                ) : (
                  data.open_jobs_low_pipeline.map((j) => (
                    <li key={j.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#e2e8f0] px-3 py-2">
                      <span>
                        <Link href={`/jobs/${j.id}`} className="font-medium text-[#0f766e] hover:underline">
                          {j.title}
                        </Link>
                        <span className="text-slate-500"> — {j.company}</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-[#f5f7f6] px-2 py-0.5 text-xs font-semibold text-slate-700">
                        {j.app_count} apps
                      </span>
                    </li>
                  ))
                )}
              </ul>
            </div>

            <div className="rounded-2xl border border-teal-200 bg-teal-50/40 p-5 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0d3b38]">
                <AlertTriangle className="h-4 w-4 text-[#0f766e]" />
                Rediscovery — strong DB matches not yet in pipeline
              </div>
              <p className="mt-1 text-xs text-slate-600">
                After running JD skill extract on jobs, we surface ≥70% skill matches who are not yet applied.
              </p>
              <ul className="mt-3 space-y-2 text-sm">
                {data.rediscovery.length === 0 ? (
                  <li className="text-slate-500">No rows yet — extract skills from job JDs on the Jobs board.</li>
                ) : (
                  data.rediscovery.map((r) => (
                    <li
                      key={r.job_id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-teal-100 bg-white px-3 py-2"
                    >
                      <Link href={`/jobs/${r.job_id}`} className="font-medium text-[#0f766e] hover:underline">
                        {r.job_title}
                      </Link>
                      <span className="shrink-0 font-bold text-[#0d3b38]">{r.strong_matches} matches</span>
                    </li>
                  ))
                )}
              </ul>
            </div>

            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-5 shadow-sm lg:col-span-2 dark:border-indigo-900/60 dark:bg-indigo-950/20">
              <div className="flex items-center gap-2 text-sm font-semibold text-indigo-950 dark:text-indigo-200">
                <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Silver Medalists — strong past interviewees ready to re-engage
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Candidates previously interviewed who exited for non-skill reasons (e.g., position filled, budget freeze, or timing) and have no active application.
              </p>
              <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                {!data.silver_medalists || data.silver_medalists.length === 0 ? (
                  <li className="text-slate-500 sm:col-span-2">No silver medalists detected yet.</li>
                ) : (
                  data.silver_medalists.map((sm) => (
                    <li
                      key={sm.candidate_id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-indigo-100 bg-white px-3.5 py-2.5 dark:border-indigo-900/50 dark:bg-slate-900"
                    >
                      <div className="min-w-0">
                        <Link
                          href={`/candidates/${sm.candidate_id}`}
                          className="block truncate font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
                        >
                          {sm.full_name}
                        </Link>
                        <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                          {sm.last_job_title} · {sm.last_reason}
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-bold tabular-nums text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                        {sm.score_hint}%
                      </span>
                    </li>
                  ))
                )}
              </ul>
            </div>
          </div>
        )}
      </div>
    </AccessGate>
  );
}
