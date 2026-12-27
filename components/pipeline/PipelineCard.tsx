"use client";

import React from "react";
import Link from "next/link";
import { Draggable } from "@hello-pangea/dnd";
import { Calendar, ClipboardList, Lock, Video } from "lucide-react";
import RowActionsMenu, { type RowActionItem } from "@/components/enterprise/RowActionsMenu";
import { INTELLIGENCE_V3_ENABLED } from "@/lib/featureFlags";
import {
  canEditCard,
  formatCardDateTime,
  getStalenessBadge,
  interviewWorkflow,
  type ApplicationRow,
  type InterviewFlow,
  type ScreeningTestSummary,
  type Stage,
} from "@/components/pipeline/types";

function InterviewSubstateBadge({
  flow,
  substatus,
}: {
  flow: InterviewFlow;
  substatus?: ApplicationRow["interview_substatus"];
}) {
  const substatusMap: Record<NonNullable<ApplicationRow["interview_substatus"]>, { label: string; className: string }> = {
    scheduled: { label: "Scheduled", className: "border-sky-200 bg-sky-50 text-sky-800" },
    completed_followup: { label: "Completed · follow-up", className: "border-violet-200 bg-violet-50 text-violet-800" },
    no_show: { label: "No show", className: "border-amber-200 bg-amber-50 text-amber-900" },
    cancelled: { label: "Cancelled", className: "border-slate-200 bg-slate-50 text-slate-600" },
  };
  const map: Record<InterviewFlow, { label: string; className: string }> = {
    no_slot: { label: "No slot", className: "border-slate-200 bg-slate-50 text-slate-600" },
    upcoming: { label: "Upcoming", className: "border-sky-200 bg-sky-50 text-sky-800" },
    awaiting: { label: "Awaiting decision", className: "border-amber-200 bg-amber-50 text-amber-900" },
  };
  const x = substatus ? substatusMap[substatus] : map[flow];
  return (
    <span className={["inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none", x.className].join(" ")}>
      {x.label}
    </span>
  );
}

function stopDragEvent(e: React.MouseEvent | React.TouchEvent | React.PointerEvent) {
  e.stopPropagation();
}

export default function PipelineCard({
  app: a,
  index,
  canManage,
  dndDisabled,
  bulkSelectMode,
  selected,
  onToggleSelected,
  busy,
  cardPad,
  cardTitleClass,
  cardSubClass,
  staleDaysThreshold,
  riskScore,
  screeningSummary,
  screeningUnavailable,
  currentUserId,
  actionItems,
  onOpenDetails,
  onSchedule,
  onDecision,
}: {
  app: ApplicationRow;
  index: number;
  stage: Stage;
  canManage: boolean;
  dndDisabled: boolean;
  bulkSelectMode: boolean;
  selected: boolean;
  onToggleSelected?: (applicationId: number) => void;
  busy: boolean;
  cardPad: string;
  cardTitleClass: string;
  cardSubClass: string;
  staleDaysThreshold: number;
  riskScore?: number;
  screeningSummary?: ScreeningTestSummary | null;
  screeningUnavailable: boolean;
  currentUserId?: number;
  actionItems: RowActionItem[];
  onOpenDetails: (app: ApplicationRow) => void;
  onSchedule?: (app: ApplicationRow) => void;
  onDecision?: (app: ApplicationRow) => void;
}) {
  const editable = canEditCard(a, canManage);
  const staleness = getStalenessBadge(a, staleDaysThreshold);
  const isDragDisabled = dndDisabled || !editable;
  const highRisk = INTELLIGENCE_V3_ENABLED && Number.isFinite(riskScore) && (riskScore ?? 0) >= 75;
  const ownerLabel =
    a.assigned_recruiter_name || (a.assigned_recruiter_user_id != null ? `User #${a.assigned_recruiter_user_id}` : "Unassigned");
  const isMine = currentUserId != null && a.assigned_recruiter_user_id === currentUserId;
  const initials = ownerLabel
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 1)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
  const roundLabel =
    typeof a.interview_round_total === "number" && a.interview_round_total > 0
      ? `Round ${a.current_interview_round_order ?? 1}/${a.interview_round_total}`
      : a.current_interview_round_label || null;

  return (
    <Draggable draggableId={`app-${a.id}`} index={index} isDragDisabled={isDragDisabled}>
      {(draggableProvided, draggableSnapshot) => (
        <div
          ref={draggableProvided.innerRef}
          {...draggableProvided.draggableProps}
          {...draggableProvided.dragHandleProps}
          onClick={() => onOpenDetails(a)}
          className={[
            "rounded-xl border bg-white shadow-sm transition-[border-color,box-shadow,background-color] duration-150 hover:border-slate-300 hover:shadow-md dark:bg-slate-900/70",
            editable ? "border-slate-200 dark:border-slate-600" : "border-slate-200/80 bg-slate-50/60 dark:border-slate-700",
            isDragDisabled ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
            cardPad,
            draggableSnapshot.isDragging ? "z-[150] select-none ring-2 ring-[#0f766e] shadow-2xl" : "",
            staleness?.tone === "rose"
              ? "border-rose-200"
              : staleness?.tone === "amber"
                ? "border-amber-200/90"
                : "",
          ].join(" ")}
          style={draggableProvided.draggableProps.style}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {bulkSelectMode ? (
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]/40 disabled:opacity-40"
                  checked={selected}
                  disabled={!editable}
                  title={editable ? `Select ${a.candidate_full_name}` : "Assigned to another recruiter (read-only)"}
                  onChange={() => editable && onToggleSelected?.(a.id)}
                  onClick={stopDragEvent}
                  onPointerDown={stopDragEvent}
                  onMouseDown={stopDragEvent}
                  aria-label={`Select ${a.candidate_full_name}`}
                />
              ) : !editable ? (
                <span
                  className="mt-1 text-slate-400"
                  title="Read-only: owned by another recruiter"
                  aria-label="Locked card"
                >
                  <Lock className="h-3.5 w-3.5" aria-hidden />
                </span>
              ) : null}

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1.5">
                  <Link
                    href={`/candidates/${a.candidate_id}?application=${a.id}`}
                    className={`${cardTitleClass} hover:text-[#0f766e] hover:underline focus:outline-none`}
                    title={a.candidate_full_name}
                    onClick={stopDragEvent}
                    onPointerDown={stopDragEvent}
                  >
                    {a.candidate_full_name}
                  </Link>
                  {!editable ? (
                    <span className="shrink-0 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-600">
                      Locked
                    </span>
                  ) : null}
                </div>

                <div className={`${cardSubClass} mt-0.5 text-slate-700`} title={a.job_title}>
                  {a.job_title}
                </div>
                {a.job_company ? (
                  <div className={`${cardSubClass} text-slate-500`} title={a.job_company}>
                    {a.job_company}
                  </div>
                ) : null}

                {highRisk ? (
                  <div className="mt-1.5">
                    <span className="inline-flex rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                      High risk · {riskScore}%
                    </span>
                  </div>
                ) : null}

                {a.stage === "Interview" ? (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {roundLabel ? (
                        <span className="inline-flex items-center rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                          {roundLabel}
                        </span>
                      ) : null}
                      <InterviewSubstateBadge flow={interviewWorkflow(a)} substatus={a.interview_substatus ?? undefined} />
                    </div>
                    {formatCardDateTime(a.interview_datetime) ? (
                      <div className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600">
                        <Calendar className="h-3 w-3 text-slate-400" aria-hidden />
                        {formatCardDateTime(a.interview_datetime)}
                      </div>
                    ) : null}
                    {a.calendar_sync_status === "google_not_connected" ? (
                      <div className="inline-flex rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                        Google not connected
                      </div>
                    ) : a.calendar_sync_status === "calendar_sync_failed" ? (
                      <div className="inline-flex rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                        Meet sync failed
                      </div>
                    ) : null}
                    {editable ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5" onClick={stopDragEvent} onPointerDown={stopDragEvent}>
                        {a.meet_link ? (
                          <a
                            href={a.meet_link}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg bg-[#0f766e] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0d5f59]"
                          >
                            <Video className="h-3 w-3" aria-hidden />
                            Join Meet
                          </a>
                        ) : !a.interview_datetime ? (
                          <button
                            type="button"
                            onClick={() => onSchedule?.(a)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Calendar className="h-3 w-3" aria-hidden />
                            Schedule
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => onDecision?.(a)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <ClipboardList className="h-3 w-3" aria-hidden />
                          Decision
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : a.stage === "Screening" || a.stage === "Screening Failed" ? (
                  <div className="mt-2">
                    <span
                      className={[
                        "inline-flex rounded-md border px-2 py-0.5 text-[10px] font-semibold",
                        screeningUnavailable
                          ? "border-amber-200 bg-amber-50 text-amber-800"
                          : screeningSummary?.status === "submitted"
                            ? "border-sky-200 bg-sky-50 text-sky-800"
                            : "border-slate-200 bg-slate-50 text-slate-600",
                      ].join(" ")}
                    >
                      {screeningUnavailable
                        ? "Test status unavailable"
                        : !screeningSummary
                          ? "Screening: pending"
                          : `Test ${screeningSummary.status}${screeningSummary.score == null ? "" : ` · ${screeningSummary.score}/100`}`}
                    </span>
                  </div>
                ) : a.stage === "Selected" ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {a.selected_after_rounds ? (
                      <span className="inline-flex rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                        Selected after {a.selected_after_rounds} rounds
                      </span>
                    ) : null}
                    {a.onboarding_status ? (
                      <span className="inline-flex rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                        Onboarding: {a.onboarding_status.replace(/_/g, " ")}
                      </span>
                    ) : null}
                  </div>
                ) : a.stage === "Rejected" && a.rejected_in_round_order ? (
                  <div className="mt-2 text-[11px] font-medium text-rose-700">
                    Rejected in round {a.rejected_in_round_order}
                  </div>
                ) : null}

                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-slate-600" title={ownerLabel}>
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[10px] font-bold text-slate-700">
                      {initials || "?"}
                    </span>
                    <span className="truncate">
                      {ownerLabel}
                      {isMine ? " · You" : ""}
                    </span>
                  </div>
                  {staleness ? (
                    <span
                      className={[
                        "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none",
                        staleness.tone === "rose"
                          ? "border-rose-200 bg-rose-50 text-rose-800"
                          : "border-amber-200 bg-amber-50 text-amber-900",
                      ].join(" ")}
                    >
                      {staleness.label}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            {editable ? (
              <div
                className={["shrink-0", busy ? "pointer-events-none opacity-50" : ""].join(" ")}
                onClick={stopDragEvent}
                onMouseDown={stopDragEvent}
                onTouchStart={stopDragEvent}
                onPointerDown={stopDragEvent}
              >
                <RowActionsMenu
                  ariaLabel={`Actions for ${a.candidate_full_name}`}
                  items={actionItems}
                />
              </div>
            ) : null}
          </div>
        </div>
      )}
    </Draggable>
  );
}
