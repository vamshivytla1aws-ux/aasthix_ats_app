"use client";

import React from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Briefcase, Copy, ExternalLink, MapPin, Pencil, Sparkles, User, X } from "lucide-react";
import ViewportPortal from "@/components/ui/ViewportPortal";
import { ATS_EASE, ATS_SPRING } from "@/components/ui/MotionPrimitives";
import {
  formatShortDate,
  jobDaysOpen,
  jobStatusPillClass,
  type JobRow,
} from "@/components/jobs/jobTypes";

export default function JdPreviewDrawer({
  job,
  canEdit,
  onClose,
  onEdit,
  onMatch,
  onCopyCareersLink,
}: {
  job: JobRow | null;
  canEdit: boolean;
  onClose: () => void;
  onEdit: (job: JobRow) => void;
  onMatch: (job: JobRow) => void;
  onCopyCareersLink: (job: JobRow) => void;
}) {
  if (!job) return null;

  const sc = job.stage_counts;
  const ageDays = jobDaysOpen(job.created_at);

  return (
    <ViewportPortal onClose={onClose}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex justify-end" role="dialog" aria-modal="true" aria-label={`JD preview for ${job.title}`}>
        <motion.button
          type="button"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.16, ease: ATS_EASE }}
          className="absolute inset-0 bg-slate-950/35 backdrop-blur-[1px]"
          aria-label="Close preview"
          data-viewport-close
        />
        <motion.aside
          initial={{ x: "100%" }}
          animate={{ x: 0 }}
          transition={ATS_SPRING}
          className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-700">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-bold text-slate-900 dark:text-slate-100">{job.title}</h2>
                <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${jobStatusPillClass(job.status)}`}>
                  {job.status}
                </span>
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <Briefcase className="h-3.5 w-3.5 opacity-70" aria-hidden />
                  {job.vendor_name || job.company}
                </span>
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 opacity-70" aria-hidden />
                  {job.location}
                </span>
                <span className="inline-flex items-center gap-1">
                  <User className="h-3.5 w-3.5 opacity-70" aria-hidden />
                  {job.owner_name || "Unassigned"}
                </span>
              </p>
            </div>
            <button
              type="button"
              data-viewport-close
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/30">
            <Link
              href={`/pipeline?job_id=${job.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59]"
            >
              Open Pipeline
            </Link>
            <button
              type="button"
              onClick={() => onMatch(job)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              Match
            </button>
            <button
              type="button"
              onClick={() => onCopyCareersLink(job)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              Careers link
            </button>
            {canEdit ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit(job);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
                Edit
              </button>
            ) : null}
            <Link
              href={`/jobs/${job.id}`}
              className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
            >
              Full page
              <ExternalLink className="h-3 w-3" aria-hidden />
            </Link>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Openings</div>
                <div className="mt-0.5 text-base font-bold text-slate-900 dark:text-slate-100">{job.open_positions ?? 1}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Applicants</div>
                <div className="mt-0.5 text-base font-bold text-slate-900 dark:text-slate-100">{job.application_count ?? 0}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Type</div>
                <div className="mt-0.5 truncate text-xs font-semibold text-slate-900 dark:text-slate-100">{job.employment_type || "Full Time"}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Age</div>
                <div className="mt-0.5 text-base font-bold text-slate-900 dark:text-slate-100">{ageDays}d</div>
              </div>
            </div>

            {sc ? (
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">Applied: {sc.applied}</span>
                <span className="rounded-md bg-amber-50 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">Screening: {sc.screening}</span>
                <span className="rounded-md bg-sky-50 px-2 py-0.5 font-medium text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">Interview: {sc.interview}</span>
                <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">Selected: {sc.selected}</span>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Experience</div>
                <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{job.experience_requirement || "—"}</div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Created</div>
                <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{formatShortDate(job.created_at)}</div>
              </div>
            </div>

            <div className="border-t border-slate-100 pt-4 dark:border-slate-800">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Job Description
              </h3>
              {job.description?.trim() ? (
                <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                  {job.description}
                </div>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400">No job description added yet.</p>
              )}
            </div>
          </div>
        </motion.aside>
      </div>
    </ViewportPortal>
  );
}
