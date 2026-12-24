"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight, ExternalLink, Lock, Send } from "lucide-react";
import { normalizeRequisitionStep, nextRequisitionStep, type RequisitionWorkflowStep } from "@/lib/requisitionWorkflow";
import {
  JOB_STATUS_STEPS,
  jobDaysOpen,
  jobStatusOptionsForSelect,
  jobStatusPillClass,
  type JobRow,
} from "@/components/jobs/jobTypes";

function OpeningsEditor({
  job,
  disabled,
  onCommit,
}: {
  job: JobRow;
  disabled: boolean;
  onCommit: (job: JobRow, next: number) => void;
}) {
  const initial = Math.max(1, Number(job.open_positions ?? 1));
  const [val, setVal] = useState(String(initial));

  function commit() {
    const parsed = Number(val);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
      setVal(String(initial));
      return;
    }
    if (parsed === initial) return; // Dirty check — never PATCH on unchanged blur
    onCommit(job, parsed);
  }

  return (
    <input
      type="number"
      min={1}
      max={1000}
      value={val}
      disabled={disabled}
      onChange={(e) => setVal(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          setVal(String(initial));
          e.currentTarget.blur();
        }
      }}
      aria-label={`Openings for ${job.title}`}
      className="w-16 rounded-lg border border-slate-200 bg-white px-2 py-1 text-center text-xs font-semibold text-slate-900 outline-none focus:border-[#0f766e] disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
    />
  );
}

export default function JobsWorkflowView({
  jobs,
  allJobsForCounts,
  activeStep,
  onStepChange,
  canManage,
  onInlineStatusChange,
  onOpeningsChange,
  onSubmitApproval,
  returnToQs,
}: {
  jobs: JobRow[];
  allJobsForCounts: JobRow[];
  activeStep: string;
  onStepChange: (step: string) => void;
  canManage: boolean;
  onInlineStatusChange: (job: JobRow, nextStatus: string) => void;
  onOpeningsChange: (job: JobRow, openings: number) => void;
  onSubmitApproval: (job: JobRow) => void;
  returnToQs: string;
}) {
  const counts = new Map<RequisitionWorkflowStep, number>();
  for (const s of JOB_STATUS_STEPS) counts.set(s, 0);
  for (const j of allJobsForCounts) {
    const s = normalizeRequisitionStep(j.status);
    counts.set(s, (counts.get(s) || 0) + 1);
  }

  return (
    <div className="space-y-4">
      {/* Lifecycle Ribbon */}
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex min-w-max items-center gap-2">
          {JOB_STATUS_STEPS.map((step, idx) => {
            const selected = activeStep === step;
            return (
              <React.Fragment key={step}>
                <button
                  type="button"
                  onClick={() => onStepChange(selected ? "all" : step)}
                  className={[
                    "inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition",
                    selected
                      ? "border-[#0d3b38] bg-[#0d3b38] text-white"
                      : "border-slate-200 bg-slate-50/80 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200",
                  ].join(" ")}
                >
                  <span>{step}</span>
                  <span
                    className={[
                      "rounded-full px-1.5 py-0.5 text-[10px]",
                      selected ? "bg-white/20 text-white" : "bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300",
                    ].join(" ")}
                  >
                    {counts.get(step) || 0}
                  </span>
                </button>
                {idx < JOB_STATUS_STEPS.length - 1 ? (
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-300 dark:text-slate-600" aria-hidden />
                ) : null}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* Workflow Cards */}
      {jobs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
          No jobs in this lifecycle step.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {jobs.map((job) => {
            const isEditable = canManage && job.can_edit !== false;
            const step = normalizeRequisitionStep(job.status);
            const nextStep = nextRequisitionStep(step);
            const detailHref = returnToQs ? `/jobs/${job.id}?returnTo=${encodeURIComponent(returnToQs)}` : `/jobs/${job.id}`;

            return (
              <div
                key={job.id}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-teal-200 dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        href={detailHref}
                        className="line-clamp-1 text-sm font-bold text-slate-900 hover:text-[#0f766e] dark:text-slate-100"
                      >
                        {job.title}
                      </Link>
                      <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                        {[job.vendor_name || job.company, job.location].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    {!isEditable ? (
                      <span title="Read-only" className="rounded-full bg-amber-50 p-1 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                        <Lock className="h-3 w-3" aria-hidden />
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isEditable ? (
                      <select
                        value={job.status}
                        aria-label={`Status for ${job.title}`}
                        onChange={(e) => onInlineStatusChange(job, e.target.value)}
                        className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-semibold outline-none ${jobStatusPillClass(
                          job.status
                        )}`}
                      >
                        {jobStatusOptionsForSelect(job.status).map((s) => (
                          <option key={s} value={s} className="bg-white text-slate-900">
                            {s}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${jobStatusPillClass(job.status)}`}>
                        {job.status}
                      </span>
                    )}
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {job.application_count ?? 0} applicants · {jobDaysOpen(job.created_at)}d
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <div className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <span>Openings:</span>
                    <OpeningsEditor
                      key={`${job.id}-${job.open_positions ?? 1}`}
                      job={job}
                      disabled={!isEditable}
                      onCommit={onOpeningsChange}
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isEditable && step === "Draft" ? (
                      <button
                        type="button"
                        onClick={() => onSubmitApproval(job)}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
                      >
                        <Send className="h-3 w-3" aria-hidden />
                        Request approval
                      </button>
                    ) : isEditable && nextStep && step !== "Closed" ? (
                      <button
                        type="button"
                        onClick={() => onInlineStatusChange(job, nextStep)}
                        className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-100 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300"
                      >
                        → {nextStep}
                      </button>
                    ) : null}

                    <Link
                      href={`/pipeline?job_id=${job.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      Pipeline
                      <ExternalLink className="h-2.5 w-2.5" aria-hidden />
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
