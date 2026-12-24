"use client";

import React from "react";
import ViewportPortal from "@/components/ui/ViewportPortal";
import type { ApplicationRow } from "@/components/pipeline/types";

export default function InterviewDecisionModal({
  app,
  busy,
  sendEmail,
  audience,
  onSendEmailChange,
  onAudienceChange,
  onDecision,
  onClose,
}: {
  app: ApplicationRow;
  busy: boolean;
  sendEmail: boolean;
  audience: "client" | "internal";
  onSendEmailChange: (checked: boolean) => void;
  onAudienceChange: (value: "client" | "internal") => void;
  onDecision: (decision: "next_round" | "final_selected" | "rejected") => void;
  onClose: () => void;
}) {
  return (
    <ViewportPortal onClose={onClose} busy={busy} dirty={sendEmail}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog)]" role="dialog" aria-modal="true" aria-label="Interview decision">
        <div data-viewport-close className="absolute inset-0 bg-black/30 dark:bg-black/50" />
        <div className="absolute inset-0 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-600 dark:bg-slate-900">
            <div className="text-lg font-semibold text-slate-900 dark:text-slate-100">Interview Decision</div>
            <div className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {app.candidate_full_name} — {app.job_title}
            </div>
            <div className="mt-2 text-xs text-slate-500">
              Current: {app.current_interview_round_label || `Round ${app.current_interview_round_order || 0}`}
            </div>
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/80 p-3">
              <div className="text-xs font-semibold text-slate-700">Candidate email</div>
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-slate-800">
                <input
                  type="checkbox"
                  checked={sendEmail}
                  onChange={(e) => onSendEmailChange(e.target.checked)}
                />
                Send email to candidate
              </label>
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-slate-800">
                <input
                  type="radio"
                  name="dec-aud"
                  checked={audience === "client"}
                  onChange={() => onAudienceChange("client")}
                  disabled={!sendEmail}
                />
                Client-facing (notify candidate)
              </label>
              <label className="mt-1 flex cursor-pointer items-center gap-2 text-sm text-slate-800">
                <input
                  type="radio"
                  name="dec-aud"
                  checked={audience === "internal"}
                  onChange={() => onAudienceChange("internal")}
                  disabled={!sendEmail}
                />
                Internal only (audit only, no candidate email)
              </label>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => onDecision("next_round")}
                disabled={busy}
                className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
              >
                Client confirmed - Move to Next Round
              </button>
              <button
                type="button"
                onClick={() => onDecision("final_selected")}
                disabled={busy}
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
              >
                Final confirmed - Mark Selected
              </button>
              <button
                type="button"
                onClick={() => onDecision("rejected")}
                disabled={busy}
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
              >
                Mark Rejected (at current round)
              </button>
            </div>
            <div className="mt-4 flex justify-end">
              <button
                data-viewport-close
                type="button"
                onClick={onClose}
                className="rounded-xl border border-gray-200 px-3 py-2 text-sm"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    </ViewportPortal>
  );
}
