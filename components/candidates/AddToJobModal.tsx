"use client";

import React, { useEffect, useState } from "react";
import { Briefcase, Loader2, X } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import ViewportPortal from "@/components/ui/ViewportPortal";

type JobOption = { id: number; title: string; company?: string | null };

export default function AddToJobModal({
  open,
  candidateIds,
  candidateLabel,
  jobs,
  onClose,
  onDone,
}: {
  open: boolean;
  candidateIds: number[];
  candidateLabel: string;
  jobs: JobOption[];
  onClose: () => void;
  onDone: (summary: { created: number; skipped: number; jobTitle: string }) => void;
}) {
  const [jobId, setJobId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setJobId("");
      setError(null);
    }
  }, [open]);

  if (!open || candidateIds.length === 0) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const jid = Number(jobId);
    if (!Number.isFinite(jid) || jid <= 0) {
      setError("Select a job opening.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetchJson<{ created_or_touched: number; skipped_existing?: number }>(
        "/api/applications/bulk",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ job_id: jid, candidate_ids: candidateIds }),
        }
      );
      const jobTitle = jobs.find((j) => j.id === jid)?.title || `Job #${jid}`;
      onDone({
        created: Number(res.created_or_touched ?? 0),
        skipped: Number(res.skipped_existing ?? 0),
        jobTitle,
      });
      onClose();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError && err.status === 403
          ? `${err.message} — pipeline.manage permission required.`
          : err instanceof Error
            ? err.message
            : "Failed to add to job";
      setError(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ViewportPortal onClose={onClose} busy={busy}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Add to job">
        <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close" data-viewport-close />
        <form onSubmit={submit} className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-50 text-[#0f766e]">
                <Briefcase className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h2 className="text-base font-bold text-slate-900">Add to job</h2>
                <p className="text-xs text-slate-500">{candidateLabel}</p>
              </div>
            </div>
            <button
              type="button"
              data-viewport-close
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
              aria-label="Close"
              disabled={busy}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {error ? (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800" role="alert">
              {error}
            </div>
          ) : null}

          <div className="mt-4">
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">Job opening</label>
            <select
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20"
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
              disabled={busy}
              required
            >
              <option value="">Select job…</option>
              {jobs.map((j) => (
                <option key={j.id} value={String(j.id)}>
                  {j.title}
                  {j.company ? ` — ${j.company}` : ""}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-slate-500">
              Adds candidate(s) in the <strong>Applied</strong> stage. Existing applications are skipped safely.
            </p>
          </div>

          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              data-viewport-close
              disabled={busy}
              className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !jobId}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {busy ? "Adding…" : "Add to pipeline"}
            </button>
          </div>
        </form>
      </div>
    </ViewportPortal>
  );
}
