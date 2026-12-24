"use client";

import React from "react";
import Link from "next/link";
import { Calendar, ExternalLink, Plus, User, Video } from "lucide-react";
import {
  formatApplicationStageLabel,
  formatDateTimeIST,
  stageBadgeClass,
  type CandidateApplication,
} from "@/components/candidate/profileTypes";

function substatusLabel(sub: string | null): { text: string; tone: string } | null {
  if (!sub) return null;
  if (sub === "completed_followup") {
    return {
      text: "Completed — follow-up pending",
      tone: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300",
    };
  }
  if (sub === "no_show") {
    return {
      text: "No show",
      tone: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300",
    };
  }
  if (sub === "cancelled") {
    return {
      text: "Cancelled",
      tone: "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
    };
  }
  if (sub === "scheduled") {
    return {
      text: "Scheduled",
      tone: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300",
    };
  }
  return null;
}

export default function CandidateInterviewsTab({
  applications,
  canAddToJob,
  onAddToJob,
}: {
  applications: CandidateApplication[];
  canAddToJob: boolean;
  onAddToJob: () => void;
}) {
  const interviewApps = applications.filter(
    (app) =>
      app.stage === "Interview" ||
      Boolean(app.interview_datetime) ||
      Boolean(app.meet_link) ||
      Boolean(app.interview_substatus)
  );
  const otherApps = applications.filter((app) => !interviewApps.some((i) => i.id === app.id));

  if (applications.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-12 text-center dark:border-slate-700 dark:bg-slate-950/30">
        <Calendar className="h-8 w-8 text-slate-400" aria-hidden />
        <div>
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">No applications yet</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Add this candidate to a job opening before scheduling interviews.
          </p>
        </div>
        {canAddToJob ? (
          <button
            type="button"
            onClick={onAddToJob}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            Add to job
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Interviews ({interviewApps.length})
          </h3>
          <Link
            href="/interviews"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
          >
            Open Interviews Desk
            <ExternalLink className="h-3 w-3" aria-hidden />
          </Link>
        </div>

        {interviewApps.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-6 text-center text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-950/30 dark:text-slate-400">
            No interviews scheduled yet. Move an application to <strong>Interview</strong> in the Pipeline to schedule a round and send a Google Meet invite.
          </div>
        ) : (
          <ul className="space-y-3">
            {interviewApps.map((app) => {
              const sub = substatusLabel(app.interview_substatus);
              return (
                <li
                  key={app.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900/60"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {app.job_title || `Job #${app.job_id}`}
                        </span>
                        {app.job_company ? (
                          <span className="text-xs text-slate-500 dark:text-slate-400">· {app.job_company}</span>
                        ) : null}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${stageBadgeClass(app.stage)}`}>
                          {formatApplicationStageLabel(app)}
                        </span>
                        {app.current_interview_round_label ? (
                          <span className="text-xs text-slate-600 dark:text-slate-300">
                            {app.current_interview_round_label}
                          </span>
                        ) : null}
                        {sub ? (
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${sub.tone}`}>
                            {sub.text}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <Link
                      href={`/pipeline?application=${app.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      Open in Pipeline
                      <ExternalLink className="h-3 w-3" aria-hidden />
                    </Link>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-slate-100 pt-3 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
                    <div className="inline-flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 opacity-70" aria-hidden />
                      <span>
                        {app.interview_datetime ? `${formatDateTimeIST(app.interview_datetime)} IST` : "Time not scheduled yet"}
                      </span>
                    </div>
                    <div className="inline-flex items-center gap-1.5">
                      <User className="h-3.5 w-3.5 opacity-70" aria-hidden />
                      <span>Owner: {app.assigned_recruiter_name || "Unassigned"}</span>
                    </div>
                    {app.calendar_sync_status ? (
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {app.calendar_sync_status === "meet_created" || app.calendar_sync_status === "invite_sent"
                          ? "Calendar invite sent"
                          : app.calendar_sync_status === "calendar_sync_failed"
                            ? "Calendar sync failed"
                            : app.calendar_sync_status === "google_not_connected"
                              ? "Google not connected"
                              : app.calendar_sync_status}
                      </span>
                    ) : null}
                    {app.meet_link ? (
                      <a
                        href={app.meet_link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59]"
                      >
                        <Video className="h-3.5 w-3.5" aria-hidden />
                        Join Google Meet
                      </a>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {otherApps.length > 0 ? (
        <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Other Applications ({otherApps.length})
          </h4>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-700 dark:bg-slate-900/50">
            {otherApps.map((app) => (
              <li key={app.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                <div className="min-w-0">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {app.job_title || `Job #${app.job_id}`}
                  </span>
                  {app.job_company ? (
                    <span className="ml-1.5 text-slate-500 dark:text-slate-400">· {app.job_company}</span>
                  ) : null}
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Owner: {app.assigned_recruiter_name || "Unassigned"}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${stageBadgeClass(app.stage)}`}>
                    {app.stage}
                  </span>
                  <Link
                    href={`/pipeline?application=${app.id}`}
                    className="font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
                  >
                    Open →
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
