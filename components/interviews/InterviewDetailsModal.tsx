"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Copy, Lock, Video } from "lucide-react";
import ViewportPortal from "@/components/ui/ViewportPortal";
import InterviewScorecardPanel from "@/components/interviews/InterviewScorecardPanel";
import SelfSchedulePanel from "@/components/interviews/SelfSchedulePanel";
import { normalizeResumeLink } from "@/lib/resumeLink";
import { sanitizeHttpUrl } from "@/lib/security";
import {
  formatDateTime,
  getCalendarSyncBadge,
  getInterviewOutcome,
  type ApplicationRow,
  type CandidatePacketResponse,
  type ChecklistResponse,
} from "@/components/interviews/interviewTypes";

type DetailTab = "overview" | "packet" | "scorecard" | "self_schedule";

export default function InterviewDetailsModal({
  interview,
  canEdit,
  busy,
  packetLoading,
  packet,
  checklist,
  cancelReason,
  onCancelReasonChange,
  onClose,
  onReschedule,
  onCancel,
  onMarkNoShow,
  onMarkCompleted,
  onRemoveFromBoard,
  onCopySuccess,
}: {
  interview: ApplicationRow;
  canEdit: boolean;
  busy: boolean;
  packetLoading: boolean;
  packet: CandidatePacketResponse | null;
  checklist: ChecklistResponse["checklist"];
  cancelReason: string;
  onCancelReasonChange: (val: string) => void;
  onClose: () => void;
  onReschedule: (app: ApplicationRow) => void;
  onCancel: (app: ApplicationRow) => void;
  onMarkNoShow: (app: ApplicationRow) => void;
  onMarkCompleted: (app: ApplicationRow) => void;
  onRemoveFromBoard: (app: ApplicationRow) => void;
  onCopySuccess: (msg: string) => void;
}) {
  const [tab, setTab] = useState<DetailTab>("overview");
  const [copiedMeet, setCopiedMeet] = useState(false);

  useEffect(() => {
    setTab("overview");
    setCopiedMeet(false);
  }, [interview.id]);

  const outcome = getInterviewOutcome(interview);
  const syncBadge = getCalendarSyncBadge(interview);
  const safeMeetLink = sanitizeHttpUrl(interview.meet_link);
  const rawResume = packet?.candidate?.resume_url;
  const safeResumeLink = rawResume ? sanitizeHttpUrl(normalizeResumeLink(rawResume) || null) : null;

  async function copyMeetLink() {
    if (!safeMeetLink) return;
    try {
      await navigator.clipboard.writeText(safeMeetLink);
      setCopiedMeet(true);
      onCopySuccess("Google Meet link copied.");
      window.setTimeout(() => setCopiedMeet(false), 2000);
    } catch {
      onCopySuccess("Copy failed — open the link directly.");
    }
  }

  return (
    <ViewportPortal onClose={onClose} busy={busy}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog)]" role="dialog" aria-modal="true" aria-label="Interview details">
        <div data-viewport-close className="absolute inset-0 bg-black/30" />
        <div className="absolute inset-0 flex items-center justify-center p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#e2e8f0] bg-white p-6 shadow-md">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold text-[#0d3b38]">
                    {interview.candidate_id ? (
                      <Link href={`/candidates/${interview.candidate_id}?application=${interview.id}`} className="hover:underline">
                        {interview.candidate_full_name}
                      </Link>
                    ) : (
                      interview.candidate_full_name
                    )}
                  </h2>
                  <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${outcome.className}`}>
                    {outcome.label}
                  </span>
                </div>
                <div className="mt-1 text-sm text-slate-600">
                  {interview.job_title}
                  {interview.job_company ? ` · ${interview.job_company}` : ""}
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="shrink-0 rounded-xl border border-[#e2e8f0] px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-[#f5f7f6]"
              >
                Close
              </button>
            </div>

            {!canEdit ? (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] px-3.5 py-2 text-xs text-slate-600">
                <Lock className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                View-only access. You need edit permission on this job to update schedule, scorecards, or booking links.
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-1 border-b border-[#e2e8f0]" role="tablist" aria-label="Interview detail sections">
              {(
                [
                  ["overview", "Overview"],
                  ["packet", "Packet"],
                  ["scorecard", "Scorecard"],
                  ["self_schedule", "Self-schedule"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={`border-b-2 px-3 py-2 text-xs font-semibold transition ${
                    tab === key
                      ? "border-[#0f766e] text-[#0f766e]"
                      : "border-transparent text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="mt-4 space-y-3">
              {tab === "overview" ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4">
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Date & Time (IST)</div>
                      <div className="mt-1 text-sm font-medium text-slate-900">{formatDateTime(interview.interview_datetime)}</div>
                      {interview.interview_duration_minutes ? (
                        <div className="mt-0.5 text-xs text-slate-500">{interview.interview_duration_minutes} minutes</div>
                      ) : null}
                    </div>
                    <div className="rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4">
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Calendar Sync</div>
                      <div className="mt-1 flex items-center gap-2">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${syncBadge.className}`}>
                          {syncBadge.label}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        Last sync: {formatDateTime(interview.calendar_last_synced_at)}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4 text-sm text-slate-700">
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Google Meet & Attendees</div>
                    <div>Organizer: {interview.calendar_organizer_email || "—"}</div>
                    <div>
                      Attendees:{" "}
                      {interview.interview_attendee_emails?.length
                        ? interview.interview_attendee_emails.join(", ")
                        : "—"}
                    </div>
                    {safeMeetLink ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <a
                          href={safeMeetLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0d5f59]"
                        >
                          <Video className="h-3.5 w-3.5" />
                          Join Google Meet
                        </a>
                        <button
                          type="button"
                          onClick={() => void copyMeetLink()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          {copiedMeet ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                          {copiedMeet ? "Copied!" : "Copy link"}
                        </button>
                      </div>
                    ) : null}
                    {interview.calendar_sync_error ? (
                      <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                        Sync error: {interview.calendar_sync_error}
                      </div>
                    ) : null}
                  </div>

                  {interview.interview_reschedule_reason || interview.interview_cancel_reason ? (
                    <div className="space-y-1 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4 text-xs text-slate-700">
                      {interview.interview_reschedule_reason ? (
                        <div>Last reschedule reason: {interview.interview_reschedule_reason}</div>
                      ) : null}
                      {interview.interview_cancel_reason ? (
                        <div>Last cancel reason: {interview.interview_cancel_reason}</div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}

              {tab === "packet" ? (
                <div className="rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4">
                  <div className="text-sm font-semibold text-[#0d3b38]">Interview Packet</div>
                  {packetLoading ? (
                    <div className="mt-2 text-sm text-slate-500">Loading packet…</div>
                  ) : (
                    <div className="mt-2 space-y-2 text-sm text-slate-700">
                      <div>Email: {packet?.candidate?.email || "—"}</div>
                      <div>Phone: {packet?.candidate?.phone || "—"}</div>
                      <div>Location: {packet?.candidate?.location || "—"}</div>
                      <div>Skills: {packet?.candidate?.skills || "—"}</div>
                      <div>
                        Resume:{" "}
                        {safeResumeLink ? (
                          <a
                            href={safeResumeLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold text-[#0f766e] hover:underline"
                          >
                            Open resume
                          </a>
                        ) : (
                          "—"
                        )}
                      </div>
                      <div className="border-t border-[#e2e8f0] pt-2 text-xs text-slate-600">
                        Checklist questions: {checklist?.length || 0} · Asked: {checklist?.filter((x) => x.asked).length || 0} · Notes:{" "}
                        {packet?.notes?.length || 0}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}

              {tab === "scorecard" ? (
                <InterviewScorecardPanel
                  applicationId={interview.id}
                  jobId={interview.job_id}
                  canEdit={canEdit}
                />
              ) : null}

              {tab === "self_schedule" ? (
                <SelfSchedulePanel applicationId={interview.id} canEdit={canEdit} />
              ) : null}
            </div>

            {canEdit && interview.stage === "Interview" ? (
              <>
                <div className="mt-5">
                  <label htmlFor={`cancel-reason-${interview.id}`} className="mb-1 block text-xs font-semibold text-slate-600">
                    Cancel reason
                  </label>
                  <input
                    id={`cancel-reason-${interview.id}`}
                    value={cancelReason}
                    onChange={(e) => onCancelReasonChange(e.target.value)}
                    placeholder="Candidate unavailable / duplicate / role on hold..."
                    className="w-full rounded-xl border border-[#e2e8f0] px-3 py-2 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                  />
                </div>

                <div className="mt-5 flex flex-wrap gap-2 border-t border-[#e2e8f0] pt-4">
                  <button
                    type="button"
                    onClick={() => onReschedule(interview)}
                    disabled={busy}
                    className="rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-50"
                  >
                    Reschedule
                  </button>
                  <button
                    type="button"
                    onClick={() => onCancel(interview)}
                    disabled={busy || !interview.interview_scheduled}
                    className="rounded-xl border border-[#e2e8f0] bg-white px-4 py-2 text-sm font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => onMarkNoShow(interview)}
                    disabled={busy}
                    className="rounded-xl border border-[#e2e8f0] bg-white px-4 py-2 text-sm font-semibold text-amber-700 transition hover:bg-amber-50 disabled:opacity-50"
                  >
                    Mark No-show
                  </button>
                  <button
                    type="button"
                    onClick={() => onMarkCompleted(interview)}
                    disabled={busy}
                    className="rounded-xl border border-[#e2e8f0] bg-white px-4 py-2 text-sm font-semibold text-[#0f766e] transition hover:bg-teal-50 disabled:opacity-50"
                  >
                    Mark Completed
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveFromBoard(interview)}
                    disabled={busy}
                    className="rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 transition hover:bg-red-100 disabled:opacity-50"
                  >
                    Remove from board
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </ViewportPortal>
  );
}
