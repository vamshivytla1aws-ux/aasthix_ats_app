"use client";

import React, { useEffect, useState } from "react";
import { Loader2, Mail, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import ViewportPortal from "@/components/ui/ViewportPortal";
import type { JobRow } from "@/components/jobs/jobTypes";

export default function SendJdModal({
  job,
  onClose,
  onSent,
}: {
  job: JobRow | null;
  onClose: () => void;
  onSent: (msg: string, tone: "success" | "partial" | "error") => void;
}) {
  const [emails, setEmails] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!job) return;
    setEmails("");
    setSubject(`Job Opportunity - ${job.title}`);
    setMessage("");
    setError(null);
  }, [job]);

  if (!job) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!job) return;
    if (!emails.trim()) {
      setError("Enter at least one recipient email.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetchJson<{
        ok?: boolean;
        sent: number;
        attempted: number;
        failed_emails?: Array<{ email: string; error: string }>;
      }>(`/api/jobs/${job.id}/send-jd`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emails, subject, message }),
      });
      if (res.failed_emails && res.failed_emails.length > 0) {
        onSent(
          `Sent ${res.sent}/${res.attempted} emails. Failed: ${res.failed_emails.map((f) => f.email).join(", ")}`,
          "partial"
        );
      } else {
        onSent(`JD sent to ${res.sent} recipient${res.sent === 1 ? "" : "s"}.`, "success");
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send JD.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ViewportPortal onClose={onClose} busy={busy}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Send JD by email">
        <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close" data-viewport-close />
        <form onSubmit={submit} className="relative z-10 w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-50 text-[#0f766e] dark:bg-teal-950/50 dark:text-teal-300">
                <Mail className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Send JD</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">{job.title} · {job.vendor_name || job.company}</p>
              </div>
            </div>
            <button type="button" data-viewport-close disabled={busy} className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>

          {error ? (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300" role="alert">
              {error}
            </div>
          ) : null}

          <div className="mt-4 space-y-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Recipients (max 25)</label>
              <textarea
                value={emails}
                onChange={(e) => setEmails(e.target.value)}
                rows={2}
                placeholder="recruiter1@company.com, vendor@partner.com"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                disabled={busy}
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Subject</label>
              <input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                disabled={busy}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">Optional note</label>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                placeholder="Add context, submission deadline, or target band…"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                disabled={busy}
              />
            </div>
          </div>

          <div className="mt-5 flex justify-end gap-2">
            <button type="button" data-viewport-close disabled={busy} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {busy ? "Sending…" : "Send JD"}
            </button>
          </div>
        </form>
      </div>
    </ViewportPortal>
  );
}
