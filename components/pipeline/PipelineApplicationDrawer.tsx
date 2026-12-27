"use client";

import React, { useState } from "react";
import { motion } from "framer-motion";
import Link from "next/link";
import { ATS_EASE, ATS_SPRING } from "@/components/ui/MotionPrimitives";
import { Calendar, Check, ClipboardList, Copy, ExternalLink, FileSignature, Lock, Mail, MessageCircle, Phone, Video, X } from "lucide-react";
import { INTELLIGENCE_V3_ENABLED } from "@/lib/featureFlags";
import { STAGES, type InterviewRoundHistoryEntry, type ScreeningTestSummary, type Stage } from "@/components/pipeline/types";

export type DrawerApplication = {
  id: number;
  candidate_id: number;
  stage: Stage;
  candidate_full_name: string;
  candidate_email?: string | null;
  candidate_phone?: string | null;
  job_title: string;
  job_company?: string | null;
  interview_scheduled?: boolean | null;
  interview_datetime?: string | null;
  assigned_recruiter_name?: string | null;
  assigned_recruiter_user_id?: number | null;
  current_interview_round_order?: number | null;
  current_interview_round_label?: string | null;
  interview_round_total?: number | null;
  interview_substatus?: "scheduled" | "completed_followup" | "no_show" | "cancelled" | null;
  interview_round_history?: InterviewRoundHistoryEntry[] | null;
  onboarding_status?: string | null;
  meet_link?: string | null;
  calendar_sync_status?: "meet_created" | "invite_sent" | "calendar_sync_failed" | "google_not_connected" | "calendar_event_cancelled" | null;
  can_edit?: boolean;
};

function formatWhen(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-IN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export default function PipelineApplicationDrawer({
  app,
  currentUserId,
  recruiters = [],
  screeningSummary,
  screeningUnavailable = false,
  riskScore,
  busy = false,
  onClose,
  onStageChange,
  onOwnerChange,
  onSchedule,
  onReschedule,
  onDecision,
  onMarkCompleted,
  onMarkNoShow,
  onEmail,
  onOnboarding,
  readOnly = false,
}: {
  app: DrawerApplication | null;
  currentUserId?: number;
  recruiters?: Array<{ id: number; full_name: string }>;
  screeningSummary?: ScreeningTestSummary | null;
  screeningUnavailable?: boolean;
  riskScore?: number;
  busy?: boolean;
  onClose: () => void;
  onStageChange?: (stage: Stage) => void;
  onOwnerChange?: (userId: number | null) => void;
  onSchedule: () => void;
  onReschedule: () => void;
  onDecision: () => void;
  onMarkCompleted: () => void;
  onMarkNoShow: () => void;
  onEmail: () => void;
  onOnboarding?: () => void;
  readOnly?: boolean;
}) {
  const [copiedKey, setCopiedKey] = useState<"phone" | "email" | null>(null);

  if (!app) return null;

  const isInterview = app.stage === "Interview";
  const isSelected = app.stage === "Selected";
  const roundHistory = Array.isArray(app.interview_round_history) ? app.interview_round_history : [];

  async function copyText(kind: "phone" | "email", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(kind);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      /* noop */
    }
  }

  return (
    <>
      <motion.button
        type="button"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.16, ease: ATS_EASE }}
        className="fixed inset-0 z-[119] bg-black/35 backdrop-blur-[1px] dark:bg-black/60"
        aria-label="Close panel"
        onClick={onClose}
      />
      <motion.aside
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        transition={ATS_SPRING}
        className="fixed inset-y-0 right-0 z-[120] flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-950"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pipeline-drawer-title"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="pipeline-drawer-title" className="text-lg font-bold leading-tight text-slate-900 dark:text-slate-100">
                {app.candidate_full_name}
              </h2>
              {readOnly ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                  <Lock className="h-3 w-3" aria-hidden /> Locked
                </span>
              ) : null}
            </div>
            <p className="mt-1 truncate text-sm text-slate-700 dark:text-slate-300" title={app.job_title}>
              {app.job_title}
            </p>
            <p className="truncate text-xs text-slate-500 dark:text-slate-500" title={app.job_company || undefined}>
              {app.job_company || "Client N/A"}
            </p>
          </div>
          <button
            type="button"
            className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0f766e]/40 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
            onClick={onClose}
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
          {readOnly ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Read-only view: only the assigned recruiter, job team, or an admin can edit this application.
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Stage</label>
              <select
                value={app.stage}
                disabled={readOnly || busy || !onStageChange}
                onChange={(e) => onStageChange?.(e.target.value as Stage)}
                className="w-full rounded-xl border border-[#0f766e]/40 bg-white px-3 py-2 text-sm font-medium text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-500"
              >
                {STAGES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Owner</label>
              <select
                value={app.assigned_recruiter_user_id != null ? String(app.assigned_recruiter_user_id) : ""}
                disabled={readOnly || busy || !onOwnerChange}
                onChange={(e) => onOwnerChange?.(e.target.value === "" ? null : Number(e.target.value))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="">Unassigned</option>
                {app.assigned_recruiter_user_id != null &&
                !recruiters.some((r) => r.id === app.assigned_recruiter_user_id) ? (
                  <option value={String(app.assigned_recruiter_user_id)}>
                    {app.assigned_recruiter_name || `User #${app.assigned_recruiter_user_id}`}
                    {currentUserId != null && app.assigned_recruiter_user_id === currentUserId ? " (You)" : ""}
                  </option>
                ) : null}
                {recruiters.map((r) => (
                  <option key={r.id} value={String(r.id)}>
                    {r.full_name}
                    {currentUserId != null && r.id === currentUserId ? " (You)" : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {app.candidate_phone ? (
              <a
                href={`tel:${app.candidate_phone.replace(/[^\d+]/g, "")}`}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Phone className="h-3.5 w-3.5" aria-hidden />
                Call
              </a>
            ) : null}
            {app.candidate_phone ? (
              <button
                type="button"
                onClick={() => void copyText("phone", app.candidate_phone!)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {copiedKey === "phone" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedKey === "phone" ? "Copied" : "Copy phone"}
              </button>
            ) : null}
            {app.candidate_email ? (
              <button
                type="button"
                onClick={() => void copyText("email", app.candidate_email!)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {copiedKey === "email" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedKey === "email" ? "Copied" : "Copy email"}
              </button>
            ) : null}
            {!readOnly ? (
              <button
                type="button"
                onClick={() => {
                  onEmail();
                  onClose();
                }}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden />
                Draft email
              </button>
            ) : null}
            <Link
              href={`/candidates/${app.candidate_id}?application=${app.id}&tab=whatsapp`}
              onClick={onClose}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-semibold text-[#0f766e] hover:bg-teal-100"
            >
              <MessageCircle className="h-3.5 w-3.5" aria-hidden />
              WhatsApp
            </Link>
            <Link
              href={`/candidates/${app.candidate_id}?application=${app.id}&tab=offers`}
              onClick={onClose}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <FileSignature className="h-3.5 w-3.5" aria-hidden />
              Offers
            </Link>
          </div>

          {isInterview && !readOnly ? (
            <div className="grid grid-cols-2 gap-2">
              {app.interview_datetime ? (
                <button
                  type="button"
                  onClick={() => {
                    onReschedule();
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Calendar className="h-3.5 w-3.5" aria-hidden />
                  Reschedule
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onSchedule();
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2.5 text-xs font-semibold text-[#0f766e] hover:bg-teal-100"
                >
                  <Calendar className="h-3.5 w-3.5" aria-hidden />
                  Schedule interview
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onDecision();
                  onClose();
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0f766e] px-3 py-2.5 text-xs font-semibold text-white hover:bg-[#0d5f59]"
              >
                <ClipboardList className="h-3.5 w-3.5" aria-hidden />
                Interview decision
              </button>
            </div>
          ) : null}

          {isSelected && !readOnly && onOnboarding ? (
            <button
              type="button"
              onClick={() => {
                onOnboarding();
                onClose();
              }}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0f766e] px-3 py-2.5 text-sm font-semibold text-white hover:bg-[#0d5f59]"
            >
              {app.onboarding_status ? "Resend onboarding link" : "Send onboarding link"}
            </button>
          ) : null}

          {isInterview ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="text-xs font-bold text-slate-900">Interview Slot & Status</div>
              <div className="mt-1.5 text-xs text-slate-700">
                {app.current_interview_round_label || `Round ${app.current_interview_round_order ?? "—"}`}
                {typeof app.interview_round_total === "number" && app.interview_round_total > 0
                  ? ` (${app.current_interview_round_order ?? 0}/${app.interview_round_total})`
                  : null}{" "}
                · {formatWhen(app.interview_datetime)}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {app.interview_substatus === "completed_followup"
                  ? "Completed — follow-up pending"
                  : app.interview_substatus === "no_show"
                    ? "No show"
                    : app.interview_substatus === "cancelled"
                      ? "Cancelled"
                      : app.interview_substatus === "scheduled"
                        ? "Scheduled"
                        : "Awaiting schedule / decision"}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {app.meet_link ? (
                  <a
                    href={app.meet_link}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                  >
                    <Video className="h-3.5 w-3.5" aria-hidden />
                    Join Google Meet
                  </a>
                ) : app.calendar_sync_status === "google_not_connected" ? (
                  <span className="text-xs font-medium text-amber-700">Google Calendar not connected</span>
                ) : app.calendar_sync_status === "calendar_sync_failed" ? (
                  <span className="text-xs font-medium text-rose-700">Meet sync failed</span>
                ) : null}
                {!readOnly && app.interview_substatus !== "completed_followup" ? (
                  <button
                    type="button"
                    onClick={() => {
                      onMarkCompleted();
                      onClose();
                    }}
                    className="rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-800 hover:bg-violet-100"
                  >
                    Mark completed
                  </button>
                ) : null}
                {!readOnly && app.interview_substatus !== "no_show" ? (
                  <button
                    type="button"
                    onClick={() => {
                      onMarkNoShow();
                      onClose();
                    }}
                    className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                  >
                    Mark no show
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {roundHistory.length > 0 ? (
            <div>
              <div className="mb-2 text-xs font-bold text-slate-900">Round History</div>
              <ol className="space-y-2 border-l-2 border-teal-200 pl-3">
                {roundHistory.slice(-8).map((h, i) => (
                  <li key={`${String(h.created_at)}-${i}`} className="relative text-xs text-slate-700">
                    <span className="absolute -left-[17px] top-1 h-2 w-2 rounded-full bg-[#0f766e]" aria-hidden />
                    <span className="font-semibold">
                      {h.new_round_label?.trim() || `Round ${h.new_round_order ?? "—"}`}
                    </span>
                    {h.event_type ? <span className="text-slate-500"> · {h.event_type.replace(/_/g, " ")}</span> : null}
                    {h.created_at ? <span className="block text-[11px] text-slate-400">{formatWhen(h.created_at)}</span> : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {screeningSummary || screeningUnavailable ? (
            <div>
              <div className="mb-1 text-xs font-bold text-slate-900">Screening Test</div>
              <div className={["text-xs", screeningUnavailable ? "font-medium text-amber-700" : "text-slate-600"].join(" ")}>
                {screeningUnavailable
                  ? "Test status unavailable"
                  : screeningSummary
                    ? `${screeningSummary.status.charAt(0).toUpperCase() + screeningSummary.status.slice(1)}${screeningSummary.score != null ? ` · ${screeningSummary.score}/100` : ""}`
                    : "Pending"}
              </div>
            </div>
          ) : null}

          {INTELLIGENCE_V3_ENABLED && Number.isFinite(riskScore) ? (
            <div>
              <div className="mb-1.5 text-xs font-bold text-slate-900">Risk Score</div>
              <span
                className={[
                  "inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold",
                  (riskScore ?? 0) >= 75
                    ? "bg-rose-100 text-rose-800"
                    : (riskScore ?? 0) >= 45
                      ? "bg-amber-100 text-amber-900"
                      : "bg-emerald-100 text-emerald-800",
                ].join(" ")}
              >
                {(riskScore ?? 0) >= 75 ? "High" : (riskScore ?? 0) >= 45 ? "Medium" : "Low"} · {riskScore ?? 0}%
              </span>
            </div>
          ) : null}

          <div className="border-t border-slate-100 pt-4">
            <Link
              href={`/candidates/${app.candidate_id}?application=${app.id}`}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-[#0f766e] hover:bg-slate-50"
              onClick={onClose}
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              Open full candidate profile
            </Link>
          </div>
        </div>
      </motion.aside>
    </>
  );
}
