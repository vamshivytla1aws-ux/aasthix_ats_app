"use client";

import React from "react";
import Link from "next/link";
import { Calendar, Lock, Mail, MoreVertical, Phone, Video } from "lucide-react";
import RowActionsMenu, { type RowActionItem } from "@/components/enterprise/RowActionsMenu";
import {
  canEditCard,
  daysSince,
  formatCardDateTime,
  getStalenessBadge,
  stagePillStyles,
  type ApplicationRow,
  type ScreeningTestSummary,
  type Stage,
} from "@/components/pipeline/types";

export default function PipelineTableView({
  applications,
  canManage,
  bulkSelectMode,
  selectedApplicationIds,
  onToggleApplicationSelected,
  onToggleSelectAllVisible,
  currentUserId,
  staleDaysThreshold,
  screeningByApplication,
  screeningUnavailable,
  busyId,
  buildActionItems,
  onOpenDetails,
  onSchedule,
  onDecision,
  onEmail,
  onOnboarding,
}: {
  applications: ApplicationRow[];
  canManage: boolean;
  bulkSelectMode: boolean;
  selectedApplicationIds?: Set<number>;
  onToggleApplicationSelected?: (applicationId: number) => void;
  onToggleSelectAllVisible?: (ids: number[], selectAll: boolean) => void;
  currentUserId?: number;
  staleDaysThreshold: number;
  screeningByApplication: Record<number, ScreeningTestSummary | null>;
  screeningUnavailable: boolean;
  busyId: number | null;
  buildActionItems: (app: ApplicationRow, stage: Stage) => RowActionItem[];
  onOpenDetails: (app: ApplicationRow) => void;
  onSchedule: (app: ApplicationRow) => void;
  onDecision: (app: ApplicationRow) => void;
  onEmail: (app: ApplicationRow) => void;
  onOnboarding: (app: ApplicationRow) => void;
}) {
  const editableIds = applications.filter((a) => canEditCard(a, canManage)).map((a) => a.id);
  const selectedCount = editableIds.filter((id) => selectedApplicationIds?.has(id)).length;
  const allEditableSelected = editableIds.length > 0 && selectedCount === editableIds.length;

  function renderRoundOrSlot(a: ApplicationRow) {
    if (a.stage === "Interview") {
      const roundText =
        typeof a.interview_round_total === "number" && a.interview_round_total > 0
          ? `R${a.current_interview_round_order ?? 1}/${a.interview_round_total}`
          : a.current_interview_round_label || "Interview";
      const when = formatCardDateTime(a.interview_datetime);
      return (
        <span className="text-xs text-slate-700">
          {roundText} · {when || "No slot"}
        </span>
      );
    }
    if (a.stage === "Screening" || a.stage === "Screening Failed") {
      if (screeningUnavailable) return <span className="text-xs text-amber-700">Test unavailable</span>;
      const s = screeningByApplication[a.id];
      if (!s) return <span className="text-xs text-slate-500">Test pending</span>;
      return (
        <span className="text-xs text-slate-700">
          Test {s.status}
          {s.score != null ? ` · ${s.score}/100` : ""}
        </span>
      );
    }
    if (a.stage === "Rejected" && a.rejected_in_round_order) {
      return <span className="text-xs text-rose-700">Rejected in R{a.rejected_in_round_order}</span>;
    }
    if (a.stage === "Selected" && a.selected_after_rounds) {
      return <span className="text-xs text-emerald-700">After {a.selected_after_rounds} rounds</span>;
    }
    return <span className="text-xs text-slate-400">—</span>;
  }

  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
      <table className="w-full min-w-[920px] border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
            <th className="w-10 px-4 py-3">
              {canManage ? (
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]/40 disabled:opacity-40"
                  checked={allEditableSelected}
                  disabled={editableIds.length === 0}
                  onChange={() => onToggleSelectAllVisible?.(editableIds, !allEditableSelected)}
                  aria-label="Select all editable rows"
                />
              ) : null}
            </th>
            <th className="px-3 py-3">Candidate</th>
            <th className="px-3 py-3">Job / Client</th>
            <th className="px-3 py-3">Stage</th>
            <th className="px-3 py-3">Round / Slot</th>
            <th className="px-3 py-3">Days in Stage</th>
            <th className="px-3 py-3">Owner</th>
            <th className="px-4 py-3 text-right">Quick Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {applications.map((a) => {
            const editable = canEditCard(a, canManage);
            const staleness = getStalenessBadge(a, staleDaysThreshold);
            const idleDays = daysSince(a.updated_at);
            const wholeDays = Number.isFinite(idleDays) ? `${Math.max(0, Math.floor(idleDays))}d` : "—";
            const checked = Boolean(selectedApplicationIds?.has(a.id));
            const contactParts = [a.candidate_phone, a.candidate_email].filter(Boolean).join(" · ");

            return (
              <tr
                key={a.id}
                onClick={() => onOpenDetails(a)}
                className={[
                  "cursor-pointer transition hover:bg-slate-50/80",
                  checked ? "bg-teal-50/40" : "",
                  busyId === a.id ? "opacity-60" : "",
                ].join(" ")}
              >
                <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]/40 disabled:opacity-40"
                    checked={checked}
                    disabled={!editable || (!bulkSelectMode && !selectedApplicationIds?.size && !editable)}
                    title={editable ? `Select ${a.candidate_full_name}` : "Locked: owned by another recruiter"}
                    onChange={() => editable && onToggleApplicationSelected?.(a.id)}
                    aria-label={`Select ${a.candidate_full_name}`}
                  />
                </td>
                <td className="px-3 py-3">
                  <div className="flex items-center gap-1.5">
                    <Link
                      href={`/candidates/${a.candidate_id}?application=${a.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className="font-semibold text-slate-900 hover:text-[#0f766e] hover:underline"
                    >
                      {a.candidate_full_name}
                    </Link>
                    {!editable ? (
                      <span
                        className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-600"
                        title="Read-only: owned by another recruiter"
                      >
                        <Lock className="h-2.5 w-2.5" aria-hidden /> Locked
                      </span>
                    ) : null}
                  </div>
                  {contactParts ? (
                    <div className="mt-0.5 max-w-[240px] truncate text-xs text-slate-500" title={contactParts}>
                      {contactParts}
                    </div>
                  ) : null}
                </td>
                <td className="px-3 py-3">
                  <div className="max-w-[220px] truncate text-slate-800" title={a.job_title}>
                    {a.job_title}
                  </div>
                  {a.job_company ? (
                    <div className="max-w-[220px] truncate text-xs text-slate-500" title={a.job_company}>
                      {a.job_company}
                    </div>
                  ) : null}
                </td>
                <td className="px-3 py-3">
                  <span
                    className={[
                      "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold",
                      stagePillStyles[a.stage] ?? stagePillStyles.Applied,
                    ].join(" ")}
                  >
                    {a.stage}
                  </span>
                </td>
                <td className="px-3 py-3">{renderRoundOrSlot(a)}</td>
                <td className="px-3 py-3">
                  {staleness ? (
                    <span
                      className={[
                        "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold",
                        staleness.tone === "rose"
                          ? "border-rose-200 bg-rose-50 text-rose-800"
                          : "border-amber-200 bg-amber-50 text-amber-900",
                      ].join(" ")}
                    >
                      {staleness.label}
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-slate-600 tabular-nums">{wholeDays}</span>
                  )}
                </td>
                <td className="px-3 py-3">
                  <span className="text-xs text-slate-700">
                    {a.assigned_recruiter_name || (a.assigned_recruiter_user_id != null ? `User #${a.assigned_recruiter_user_id}` : "Unassigned")}
                  </span>
                  {currentUserId != null && a.assigned_recruiter_user_id === currentUserId ? (
                    <span className="ml-1.5 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-semibold text-teal-900">
                      You
                    </span>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                  <div className="inline-flex items-center justify-end gap-1.5">
                    {a.candidate_phone ? (
                      <a
                        href={`tel:${a.candidate_phone.replace(/[^\d+]/g, "")}`}
                        title={`Call ${a.candidate_phone}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-[#0f766e]"
                      >
                        <Phone className="h-3.5 w-3.5" aria-hidden />
                      </a>
                    ) : null}
                    {editable && a.stage === "Interview" ? (
                      a.meet_link ? (
                        <a
                          href={a.meet_link}
                          target="_blank"
                          rel="noreferrer"
                          title="Join Google Meet"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                        >
                          <Video className="h-3.5 w-3.5" aria-hidden />
                        </a>
                      ) : !a.interview_datetime ? (
                        <button
                          type="button"
                          onClick={() => onSchedule(a)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Schedule
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onDecision(a)}
                          className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-[#0f766e] hover:bg-teal-100"
                        >
                          Decision
                        </button>
                      )
                    ) : null}
                    {editable && a.stage === "Selected" ? (
                      <button
                        type="button"
                        onClick={() => onOnboarding(a)}
                        className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-[#0f766e] hover:bg-teal-100"
                      >
                        Onboarding
                      </button>
                    ) : null}
                    {editable && a.stage === "Screening" ? (
                      <button
                        type="button"
                        onClick={() => onEmail(a)}
                        title="Draft email"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      >
                        <Mail className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    ) : null}
                    {editable ? (
                      <RowActionsMenu
                        ariaLabel={`Actions for ${a.candidate_full_name}`}
                        items={buildActionItems(a, a.stage)}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenDetails(a)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                        title="View details"
                      >
                        <MoreVertical className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    )}
                    {editable && a.stage === "Interview" && a.interview_datetime && !a.meet_link ? (
                      <button
                        type="button"
                        onClick={() => onSchedule(a)}
                        title="Reschedule"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      >
                        <Calendar className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
