"use client";

import React, { useCallback, useState } from "react";
import useSWR from "swr";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { formatShortDate } from "@/components/jobs/jobTypes";

type Approval = {
  id: number;
  job_id: number;
  requester_id: number;
  approver_id: number | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  notes: string | null;
  decided_at: string | null;
  created_at: string;
  requester_email?: string;
  approver_email?: string;
};

type ApprovalPanelProps = {
  jobId: number;
  jobStatus: string;
  canManage: boolean;
  canApprove: boolean;
  currentUserId?: number | null;
  onStatusChange?: () => void;
  onToast?: (message: string, variant: "success" | "error") => void;
};

function badgeClass(status: Approval["status"]) {
  if (status === "approved") return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300";
  if (status === "pending") return "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-800/60 dark:bg-indigo-950/40 dark:text-indigo-300";
  if (status === "rejected") return "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300";
  return "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";
}

export default function ApprovalPanel({
  jobId,
  jobStatus,
  canManage,
  canApprove,
  currentUserId = null,
  onStatusChange,
  onToast,
}: ApprovalPanelProps) {
  const { data, error, isLoading, mutate } = useSWR<{ approvals: Approval[] }>(
    `/api/approvals?job_id=${jobId}`,
    (url: string) => apiFetchJson<{ approvals: Approval[] }>(url)
  );

  const approvals = data?.approvals ?? [];
  const pending = approvals.find((a) => a.status === "pending");
  const latest = approvals[0];

  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState("");

  const toast = useCallback((msg: string, v: "success" | "error") => onToast?.(msg, v), [onToast]);

  const handleError = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof ApiError && e.status === 403) {
        toast(e.message || "Permission denied for this approval action.", "error");
      } else {
        toast((e as Error)?.message || fallback, "error");
      }
    },
    [toast]
  );

  const submitForApproval = useCallback(async () => {
    setBusy(true);
    try {
      await apiFetchJson("/api/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId, notes: notes.trim() || undefined }),
      });
      toast("Submitted for approval.", "success");
      setNotes("");
      void mutate();
      onStatusChange?.();
    } catch (e) {
      handleError(e, "Failed to submit approval");
    } finally {
      setBusy(false);
    }
  }, [jobId, notes, mutate, onStatusChange, toast, handleError]);

  const handleDecision = useCallback(
    async (action: "approve" | "reject" | "cancel") => {
      if (!pending) return;
      setBusy(true);
      try {
        await apiFetchJson("/api/approvals", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: pending.id, action, notes: notes.trim() || undefined }),
        });
        toast(`Approval ${action === "approve" ? "approved" : action === "reject" ? "rejected" : "cancelled"}.`, "success");
        setNotes("");
        void mutate();
        onStatusChange?.();
      } catch (e) {
        handleError(e, `Failed to ${action} request`);
      } finally {
        setBusy(false);
      }
    },
    [pending, notes, mutate, onStatusChange, toast, handleError]
  );

  const isDraft = jobStatus === "Draft" || !jobStatus;
  const isSelfRequest = pending && currentUserId != null && Number(pending.requester_id) === currentUserId;
  const canDecide = Boolean(canApprove && !isSelfRequest);
  const canCancel = Boolean(canApprove && (isSelfRequest || canManage));

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Approvals</h3>
        {latest ? (
          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize ${badgeClass(latest.status)}`}>
            {latest.status}
          </span>
        ) : null}
      </div>

      {isLoading ? (
        <div className="mt-2 h-4 w-32 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
      ) : error ? (
        <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">Could not load approvals.</p>
      ) : (
        <div className="mt-2 space-y-2.5">
          {latest && !pending ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {latest.status === "approved" ? "Approved" : latest.status === "rejected" ? "Rejected" : "Cancelled"}
              {latest.approver_email ? ` by ${latest.approver_email}` : ""} ·{" "}
              {formatShortDate(latest.decided_at || latest.created_at)}
            </p>
          ) : null}

          {isDraft && !pending && canManage ? (
            <div className="space-y-2">
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional note for approver…"
                rows={2}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitForApproval()}
                className="w-full rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
              >
                {busy ? "Submitting…" : "Submit for approval"}
              </button>
            </div>
          ) : null}

          {pending ? (
            <div className="space-y-2 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
              <p className="text-xs text-slate-700 dark:text-slate-300">
                Requested by <span className="font-semibold">{pending.requester_email ?? `User #${pending.requester_id}`}</span>
                {pending.notes ? ` — "${pending.notes}"` : ""}
              </p>
              {canDecide || canCancel ? (
                <>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Decision note (optional)…"
                    rows={2}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {canDecide ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDecision("approve")}
                          className="rounded-lg bg-[#0f766e] px-3 py-1 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDecision("reject")}
                          className="rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </>
                    ) : null}
                    {canCancel ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDecision("cancel")}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </>
              ) : (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  {isSelfRequest
                    ? "Waiting for another approver (self-approval disabled)."
                    : "Awaiting approver with approvals.manage permission."}
                </p>
              )}
            </div>
          ) : null}

          {approvals.length > 0 ? (
            <details className="pt-1">
              <summary className="cursor-pointer text-xs font-semibold text-[#0f766e] hover:underline dark:text-teal-400">
                View history ({approvals.length})
              </summary>
              <ul className="mt-2 space-y-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                {approvals.map((a) => (
                  <li key={a.id} className="rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/40">
                    <div className="font-semibold capitalize">{a.status} · {formatShortDate(a.decided_at || a.created_at)}</div>
                    <div className="truncate text-slate-500">
                      {a.requester_email ?? `#${a.requester_id}`}
                      {a.approver_email ? ` → ${a.approver_email}` : ""}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          ) : !isDraft ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">No approval requests recorded.</p>
          ) : null}
        </div>
      )}
    </div>
  );
}
