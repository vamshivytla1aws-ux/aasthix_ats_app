"use client";

import React from "react";
import Link from "next/link";
import { Draggable } from "@hello-pangea/dnd";
import { Lock } from "lucide-react";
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
    scheduled: {
      label: "Scheduled",
      className: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-100",
    },
    completed_followup: {
      label: "Completed · follow-up",
      className: "border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-800 dark:bg-violet-950/60 dark:text-violet-100",
    },
    no_show: {
      label: "No show",
      className: "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-100",
    },
    cancelled: {
      label: "Cancelled",
      className: "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-800/80 dark:text-slate-200",
    },
  };
  const map: Record<InterviewFlow, { label: string; className: string }> = {
    no_slot: {
      label: "No slot",
      className: "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-800/80 dark:text-slate-200",
    },
    upcoming: {
      label: "Upcoming",
      className: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-100",
    },
    awaiting: {
      label: "Awaiting decision",
      className: "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-100",
    },
  };
  const x = substatus ? substatusMap[substatus] : map[flow];
  return (
    <span
      className={[
        "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none",
        x.className,
      ].join(" ")}
    >
      {x.label}
    </span>
  );
}

function RoundIndexStepper({ currentOrder, total }: { currentOrder: number; total: number }) {
  const t = Math.max(1, Math.min(total || 1, 8));
  const o = Math.min(Math.max(currentOrder || 1, 1), t);
  return (
    <div
      className="inline-flex items-center gap-0.5 rounded-md border border-indigo-200/80 bg-indigo-50/80 px-1.5 py-0.5 dark:border-indigo-900/50 dark:bg-indigo-950/40"
      title={`Round ${o} of ${total}`}
    >
      <span className="text-[10px] font-bold tabular-nums text-indigo-900 dark:text-indigo-100">
        {o}/{total}
      </span>
      <div className="flex items-center gap-px pl-0.5" aria-hidden>
        {Array.from({ length: t }, (_, i) => {
          const step = i + 1;
          const active = step === o;
          const done = step < o;
          return (
            <span
              key={step}
              className={[
                "rounded-full",
                active
                  ? "h-2 w-2 bg-indigo-600 ring-1 ring-indigo-400/50 dark:bg-indigo-400"
                  : done
                    ? "h-1.5 w-1.5 bg-indigo-300 dark:bg-indigo-700"
                    : "h-1.5 w-1.5 bg-slate-200 dark:bg-slate-600",
              ].join(" ")}
            />
          );
        })}
      </div>
    </div>
  );
}

function stopDragMouseDown(e: React.MouseEvent | React.TouchEvent | React.PointerEvent) {
  e.stopPropagation();
}

export default function PipelineCard({
  app: a,
  index,
  stage,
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
}) {
  const editable = canEditCard(a, canManage);
  const staleness = getStalenessBadge(a, staleDaysThreshold);
  const isDragDisabled = dndDisabled || !editable;

  return (
    <Draggable draggableId={`app-${a.id}`} index={index} isDragDisabled={isDragDisabled}>
      {(draggableProvided, draggableSnapshot) => (
        <div
          ref={draggableProvided.innerRef}
          {...draggableProvided.draggableProps}
          {...draggableProvided.dragHandleProps}
          className={[
            "bg-white shadow-sm rounded-xl border transition-all duration-200 hover:shadow-md dark:bg-slate-900/70 dark:hover:border-slate-500",
            editable ? "border-slate-200 dark:border-slate-600" : "border-slate-200/80 bg-slate-50/60 dark:border-slate-700",
            isDragDisabled ? "" : "cursor-grab active:cursor-grabbing",
            cardPad,
            draggableSnapshot.isDragging ? "ring-2 ring-blue-500 shadow-lg dark:ring-blue-400" : "",
            staleness?.tone === "rose"
              ? "ring-1 ring-rose-300/90 dark:ring-rose-700/80"
              : staleness?.tone === "amber"
                ? "ring-1 ring-amber-400/90 dark:ring-amber-600/80"
                : "",
          ].join(" ")}
          style={draggableProvided.draggableProps.style}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {bulkSelectMode ? (
                <input
                  type="checkbox"
                  className="mt-1.5 h-4 w-4 shrink-0 rounded border-slate-300 disabled:opacity-40 dark:border-slate-600"
                  checked={selected}
                  disabled={!editable}
                  title={editable ? `Select ${a.candidate_full_name}` : "Assigned to another recruiter (read-only)"}
                  onChange={() => editable && onToggleSelected?.(a.id)}
                  onPointerDown={stopDragMouseDown}
                  onMouseDown={stopDragMouseDown}
                  aria-label={`Select ${a.candidate_full_name}`}
                />
              ) : !editable ? (
                <span
                  className="mt-1.5 text-slate-400 dark:text-slate-500"
                  title="Read-only: owned by another recruiter"
                  aria-label="Locked card"
                >
                  <Lock className="h-3.5 w-3.5" aria-hidden />
                </span>
              ) : (
                <span
                  className="mt-1.5 select-none text-slate-400 dark:text-slate-500"
                  aria-hidden
                  title="Drag card from anywhere, or use actions below"
                >
                  ⋮⋮
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className={cardTitleClass}>
                    <Link
                      href={`/candidates/${a.candidate_id}?application=${a.id}`}
                      className="text-inherit text-slate-900 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 rounded dark:text-slate-100 dark:ring-offset-slate-900"
                      title={a.candidate_full_name}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {a.candidate_full_name}
                    </Link>
                  </div>
                  {!editable ? (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-600"
                      title="Only the assigned recruiter, job team, or an admin can edit this card."
                    >
                      Locked
                    </span>
                  ) : null}
                  {staleness ? (
                    <span
                      className={[
                        "inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-none",
                        staleness.tone === "rose"
                          ? "border-rose-200 bg-rose-50 text-rose-800"
                          : "border-amber-200 bg-amber-50 text-amber-900",
                      ].join(" ")}
                      title="Time since last update or missing interview slot"
                    >
                      {staleness.label}
                    </span>
                  ) : null}
                </div>

                {INTELLIGENCE_V3_ENABLED && Number.isFinite(riskScore) ? (
                  <div className="mt-1">
                    <span
                      className={[
                        "inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold",
                        (riskScore ?? 0) >= 75
                          ? "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
                          : (riskScore ?? 0) >= 45
                            ? "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                            : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
                      ].join(" ")}
                      title="Application risk score"
                    >
                      Risk {riskScore ?? 0}%
                    </span>
                  </div>
                ) : null}

                <div className={`${cardSubClass} text-slate-800 dark:text-slate-200`} title={a.job_title}>
                  {a.job_title}
                </div>
                {a.job_company ? (
                  <div className={`${cardSubClass} text-slate-500 dark:text-slate-500`} title={a.job_company}>
                    {a.job_company}
                  </div>
                ) : null}

                {a.stage === "Interview" ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <InterviewSubstateBadge flow={interviewWorkflow(a)} substatus={a.interview_substatus ?? undefined} />
                    {typeof a.interview_round_total === "number" && a.interview_round_total > 0 ? (
                      <RoundIndexStepper currentOrder={a.current_interview_round_order ?? 1} total={a.interview_round_total} />
                    ) : null}
                    {formatCardDateTime(a.interview_datetime) ? (
                      <span
                        className="inline-flex max-w-[140px] truncate rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                        title={a.interview_datetime || ""}
                      >
                        {formatCardDateTime(a.interview_datetime)}
                      </span>
                    ) : null}
                    {a.meet_link ? (
                      <a
                        href={a.meet_link}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={stopDragMouseDown}
                      >
                        Join Meet
                      </a>
                    ) : a.calendar_sync_status === "google_not_connected" ? (
                      <span className="inline-flex rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                        Google not connected
                      </span>
                    ) : a.calendar_sync_status === "calendar_sync_failed" ? (
                      <span className="inline-flex rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                        Meet sync failed
                      </span>
                    ) : null}
                  </div>
                ) : a.stage === "Rejected" && a.rejected_in_round_order ? (
                  <div className="mt-2 text-[11px] font-medium text-rose-700 dark:text-rose-400">
                    Rejected in round {a.rejected_in_round_order}
                  </div>
                ) : a.stage === "Selected" && a.selected_after_rounds ? (
                  <div className="mt-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    Selected after {a.selected_after_rounds} rounds
                  </div>
                ) : a.stage === "Screening" || a.stage === "Screening Failed" ? (
                  <div
                    className={[
                      "mt-2 text-[11px]",
                      screeningUnavailable
                        ? "font-medium text-amber-700 dark:text-amber-400"
                        : "text-slate-600 dark:text-slate-400",
                    ].join(" ")}
                  >
                    {screeningUnavailable
                      ? "Test status unavailable"
                      : !screeningSummary
                        ? "Screening: pending"
                        : `Test ${screeningSummary.status}${screeningSummary.score == null ? "" : ` · ${screeningSummary.score}/100`}`}
                  </div>
                ) : null}

                {a.stage === "Selected" && a.onboarding_status ? (
                  <div className="mt-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                    Onboarding: {a.onboarding_status.replace(/_/g, " ")}
                  </div>
                ) : null}

                {a.stage === "Interview" && Array.isArray(a.interview_round_history) && a.interview_round_history.length > 0 ? (
                  <div
                    className="mt-1.5 flex flex-wrap items-center gap-0.5 text-[10px] text-slate-500 dark:text-slate-400"
                    title={a.interview_round_history
                      .slice(-5)
                      .map((h) => h.new_round_label || `R${h.new_round_order}`)
                      .join(" → ")}
                  >
                    <span className="font-medium text-slate-600 dark:text-slate-300">Trail:</span>
                    {a.interview_round_history.slice(-5).map((h, i) => (
                      <span key={`${String(h.created_at)}-${i}`} className="inline-flex items-center gap-0.5">
                        {i > 0 ? <span className="text-slate-400">→</span> : null}
                        <span>{h.new_round_label?.trim() || `R${h.new_round_order ?? ""}`}</span>
                      </span>
                    ))}
                  </div>
                ) : null}

                {a.stage === "Interview" ? (
                  <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] font-medium">
                    <Link
                      href="/interviews"
                      className="text-sky-700 hover:underline dark:text-sky-400"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={stopDragMouseDown}
                    >
                      Calendar
                    </Link>
                    <Link
                      href={`/pipeline?stage=Interview&application=${a.id}`}
                      className="text-sky-700 hover:underline dark:text-sky-400"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={stopDragMouseDown}
                    >
                      Focus
                    </Link>
                  </div>
                ) : null}

                <div
                  className="mt-2 truncate text-[10px] text-slate-500 dark:text-slate-500"
                  title={
                    a.assigned_recruiter_name
                      ? `${a.assigned_recruiter_name}${currentUserId != null && a.assigned_recruiter_user_id === currentUserId ? " (you)" : ""}`
                      : a.assigned_recruiter_user_id
                        ? `User #${a.assigned_recruiter_user_id}`
                        : "Unassigned"
                  }
                >
                  <span className="text-slate-400 dark:text-slate-500">Owner</span>{" "}
                  {a.assigned_recruiter_name ||
                    (a.assigned_recruiter_user_id != null ? `User #${a.assigned_recruiter_user_id}` : "—")}
                  {currentUserId != null && a.assigned_recruiter_user_id === currentUserId ? (
                    <span className="ml-1 rounded bg-blue-100 px-1 py-0.5 text-[9px] font-semibold text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
                      You
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            <div
              className="shrink-0 pt-0.5"
              onMouseDown={stopDragMouseDown}
              onTouchStart={stopDragMouseDown}
              onPointerDown={stopDragMouseDown}
            >
              {!editable ? (
                <button
                  type="button"
                  onClick={() => onOpenDetails(a)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
                >
                  View
                </button>
              ) : (
                <div className={busy ? "pointer-events-none opacity-50" : ""}>
                  <RowActionsMenu
                    ariaLabel={`Actions for ${a.candidate_full_name}`}
                    items={actionItems}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </Draggable>
  );
}
