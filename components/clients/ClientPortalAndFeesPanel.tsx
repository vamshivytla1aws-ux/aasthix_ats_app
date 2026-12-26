"use client";

import React, { useMemo, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import useSWR from "swr";
import { Check, Copy, ExternalLink, Link2, Pencil, Receipt, ShieldCheck, Trash2, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import Toast from "@/components/Toast";
import { DatePicker } from "@/components/ui/DateTimeFields";

type InviteRow = { id: number; label: string; expires_at: string; revoked_at: string | null };
type FeedbackRow = {
  id: number;
  candidate_name: string;
  job_title: string;
  decision: string;
  comment: string | null;
  reviewer_name: string | null;
  updated_at: string;
};
type FeeRow = {
  id: number;
  invoice_number: string | null;
  amount_inr: number;
  status: "draft" | "invoiced" | "paid" | "cancelled";
  due_date: string | null;
  job_id?: number | null;
  candidate_id?: number | null;
  job_title?: string | null;
  candidate_name?: string | null;
};

type LinkableJob = { id: number; title: string };
type LinkableCandidate = {
  application_id: number;
  candidate_id: number;
  job_id?: number;
  candidate_full_name?: string | null;
  full_name?: string | null;
  job_title?: string | null;
};

const INPUT_CLS =
  "rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100";

function formatInr(amount: number): string {
  return `₹${Math.round(Number.isFinite(amount) ? amount : 0).toLocaleString("en-IN")}`;
}

export default function ClientPortalAndFeesPanel({
  clientId,
  canManage,
  mode = "both",
  jobs = [],
  candidates = [],
  onFeesChanged,
}: {
  clientId: number;
  canManage: boolean;
  mode?: "both" | "portal" | "fees";
  jobs?: LinkableJob[];
  candidates?: LinkableCandidate[];
  onFeesChanged?: () => void;
}) {
  const showPortal = mode === "both" || mode === "portal";
  const showFees = mode === "both" || mode === "fees";

  const portalSwr = useSWR<{ invites: InviteRow[]; feedback: FeedbackRow[]; migration_required?: boolean }>(
    showPortal ? `/api/clients/${clientId}/portal` : null,
    dashboardFetcher,
    { revalidateOnFocus: false }
  );
  const feesSwr = useSWR<{ fees: FeeRow[]; migration_required?: boolean }>(
    showFees ? `/api/clients/${clientId}/placements` : null,
    dashboardFetcher,
    { revalidateOnFocus: false }
  );

  const [label, setLabel] = useState("Hiring Manager Review");
  const [days, setDays] = useState("14");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [portalBusy, setPortalBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);

  const [invoiceNum, setInvoiceNum] = useState("");
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [selectedJobId, setSelectedJobId] = useState("");
  const [selectedAppId, setSelectedAppId] = useState("");
  const [feeBusy, setFeeBusy] = useState(false);
  const [busyFeeId, setBusyFeeId] = useState<number | null>(null);
  const [editingInvoiceId, setEditingInvoiceId] = useState<number | null>(null);
  const [editingInvoiceVal, setEditingInvoiceVal] = useState("");

  const [toast, setToast] = useState<{ message: string; variant: "success" | "error" } | null>(null);

  const uniqueCandidates = useMemo(() => {
    const seen = new Set<number>();
    return candidates.filter((c) => {
      if (seen.has(c.application_id)) return false;
      seen.add(c.application_id);
      return true;
    });
  }, [candidates]);

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setToast({ message: "Portal link copied.", variant: "success" });
    } catch {
      setToast({ message: "Clipboard permission denied.", variant: "error" });
    }
  }

  async function createInvite() {
    const trimmedDays = Number(days);
    if (!Number.isFinite(trimmedDays) || trimmedDays < 1 || trimmedDays > 90) {
      setToast({ message: "Expiry days must be between 1 and 90.", variant: "error" });
      return;
    }
    setPortalBusy(true);
    try {
      const res = await apiFetchJson<{ path: string }>(`/api/clients/${clientId}/portal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: label.trim() || "Hiring Manager Review",
          expires_days: Math.trunc(trimmedDays),
        }),
      });
      const fullUrl = `${window.location.origin}${res.path}`;
      setCreatedUrl(fullUrl);
      setToast({ message: "Portal link generated. Copy it now.", variant: "success" });
      await portalSwr.mutate();
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : "Failed to generate portal link.",
        variant: "error",
      });
    } finally {
      setPortalBusy(false);
    }
  }

  async function revokeInvite(invite: InviteRow) {
    if (
      typeof window !== "undefined" &&
      !(await appConfirm(`Revoke portal link "${invite.label}"? Anyone using it will lose access immediately.`))
    ) {
      return;
    }
    setRevokingId(invite.id);
    try {
      await apiFetchJson(`/api/clients/${clientId}/portal?invite_id=${invite.id}`, {
        method: "DELETE",
      });
      setToast({ message: `Revoked "${invite.label}".`, variant: "success" });
      await portalSwr.mutate();
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : "Failed to revoke portal link.",
        variant: "error",
      });
    } finally {
      setRevokingId(null);
    }
  }

  async function addFee(e: React.FormEvent) {
    e.preventDefault();
    const numAmt = Number(amount);
    if (!amount.trim() || !Number.isFinite(numAmt) || numAmt < 0) {
      setToast({ message: "Enter a valid non-negative fee amount.", variant: "error" });
      return;
    }
    setFeeBusy(true);
    try {
      const appMatch = selectedAppId
        ? uniqueCandidates.find((c) => String(c.application_id) === selectedAppId)
        : undefined;
      await apiFetchJson(`/api/clients/${clientId}/placements`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoice_number: invoiceNum.trim() || undefined,
          amount_inr: numAmt,
          due_date: dueDate || null,
          job_id: appMatch?.job_id ?? (selectedJobId ? Number(selectedJobId) : null),
          candidate_id: appMatch?.candidate_id ?? null,
          application_id: appMatch?.application_id ?? null,
        }),
      });
      setInvoiceNum("");
      setAmount("");
      setDueDate("");
      setSelectedJobId("");
      setSelectedAppId("");
      setToast({ message: "Placement fee recorded.", variant: "success" });
      await feesSwr.mutate();
      onFeesChanged?.();
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : "Failed to add placement fee.",
        variant: "error",
      });
    } finally {
      setFeeBusy(false);
    }
  }

  async function updateFee(feeId: number, patch: { status: FeeRow["status"]; invoice_number?: string | null }) {
    setBusyFeeId(feeId);
    try {
      await apiFetchJson(`/api/clients/${clientId}/placements`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fee_id: feeId, ...patch }),
      });
      setEditingInvoiceId(null);
      setToast({ message: "Placement fee updated.", variant: "success" });
      await feesSwr.mutate();
      onFeesChanged?.();
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : "Failed to update placement fee.",
        variant: "error",
      });
    } finally {
      setBusyFeeId(null);
    }
  }

  async function deleteFee(fee: FeeRow) {
    if (
      typeof window !== "undefined" &&
      !(await appConfirm(`Delete fee record ${fee.invoice_number || formatInr(fee.amount_inr)}?`))
    ) {
      return;
    }
    setBusyFeeId(fee.id);
    try {
      await apiFetchJson(`/api/clients/${clientId}/placements?fee_id=${fee.id}`, {
        method: "DELETE",
      });
      setToast({ message: "Placement fee deleted.", variant: "success" });
      await feesSwr.mutate();
      onFeesChanged?.();
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : "Failed to delete placement fee.",
        variant: "error",
      });
    } finally {
      setBusyFeeId(null);
    }
  }

  const fees = feesSwr.data?.fees || [];
  const totalPaid = fees
    .filter((f) => f.status === "paid")
    .reduce((sum, f) => sum + Number(f.amount_inr || 0), 0);
  const totalPending = fees
    .filter((f) => f.status === "invoiced")
    .reduce((sum, f) => sum + Number(f.amount_inr || 0), 0);
  const totalDraft = fees
    .filter((f) => f.status === "draft")
    .reduce((sum, f) => sum + Number(f.amount_inr || 0), 0);

  return (
    <>
      {toast ? (
        <Toast
          message={toast.message}
          variant={toast.variant}
          onClose={() => setToast(null)}
          autoHideMs={3600}
        />
      ) : null}

      <div className={mode === "both" ? "grid gap-5 lg:grid-cols-2" : "space-y-4"}>
        {showPortal ? (
          <section className={mode === "both" ? "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900" : "space-y-4"}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100">
                  <Link2 className="h-4 w-4 text-[#0f766e]" />
                  External Client Portal
                </div>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  Active jobs &amp; reviewable stages only · Candidates masked as <code>Candidate #ID</code> (no names, email, phone, or resume exposed).
                </p>
              </div>
            </div>

            {canManage ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Portal label"
                  className={`${INPUT_CLS} min-w-[160px] flex-1`}
                />
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                  className={`${INPUT_CLS} w-20`}
                  aria-label="Expiry days"
                  title="Expiry days (1–90)"
                />
                <button
                  type="button"
                  disabled={portalBusy}
                  onClick={() => void createInvite()}
                  className="rounded-xl bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-60"
                >
                  {portalBusy ? "Generating…" : "Generate link"}
                </button>
              </div>
            ) : null}

            {createdUrl ? (
              <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs dark:border-emerald-800 dark:bg-emerald-950/40">
                <div className="font-semibold text-emerald-800 dark:text-emerald-200">
                  Copy this link now (stored hashed only — cannot be shown again):
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-white/80 px-2 py-1 font-mono text-[11px] text-emerald-900 dark:bg-slate-900 dark:text-emerald-200">
                    {createdUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyLink(createdUrl)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 font-semibold text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-slate-900 dark:text-emerald-300"
                    aria-label="Copy portal link"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </button>
                  <a
                    href={createdUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg bg-white p-1.5 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-slate-900 dark:text-emerald-300"
                    aria-label="Open portal link"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            ) : null}

            {portalSwr.error ? (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                Failed to load portal invites.{" "}
                <button type="button" onClick={() => void portalSwr.mutate()} className="font-semibold underline">
                  Retry
                </button>
              </div>
            ) : portalSwr.isLoading ? (
              <div className="mt-3 space-y-2">
                <div className="h-11 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
                <div className="h-11 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
              </div>
            ) : (
              <div className="mt-3 space-y-2 text-xs">
                {(portalSwr.data?.invites || []).map((inv) => {
                  const expired = !inv.revoked_at && Date.parse(inv.expires_at) < Date.now();
                  return (
                    <div
                      key={inv.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-950/40"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{inv.label}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {inv.revoked_at
                            ? "Revoked"
                            : expired
                              ? `Expired ${new Date(inv.expires_at).toLocaleDateString("en-IN")}`
                              : `Active · Expires ${new Date(inv.expires_at).toLocaleDateString("en-IN")}`}
                        </div>
                      </div>
                      {canManage && !inv.revoked_at ? (
                        <button
                          type="button"
                          disabled={revokingId === inv.id}
                          onClick={() => void revokeInvite(inv)}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                        >
                          {revokingId === inv.id ? "Revoking…" : "Revoke"}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
                {(portalSwr.data?.invites || []).length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    No shareable links generated yet.
                  </p>
                ) : null}
              </div>
            )}

            {(portalSwr.data?.feedback || []).length > 0 ? (
              <div className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Recent Client Feedback
                </div>
                <ul className="mt-2 space-y-2 text-xs">
                  {(portalSwr.data?.feedback || []).slice(0, 10).map((fb) => (
                    <li
                      key={fb.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-950/40"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {fb.candidate_name}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400"> · {fb.job_title}</span>
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${
                            fb.decision === "shortlist"
                              ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                              : fb.decision === "hold"
                                ? "bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                                : "bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                          }`}
                        >
                          {fb.decision}
                        </span>
                      </div>
                      {fb.comment ? (
                        <p className="mt-1 text-slate-600 dark:text-slate-300">{fb.comment}</p>
                      ) : null}
                      <div className="mt-1 text-[10px] text-slate-400">
                        {fb.reviewer_name ? `By ${fb.reviewer_name} · ` : ""}
                        {fb.updated_at ? new Date(fb.updated_at).toLocaleString("en-IN") : ""}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        ) : null}

        {showFees ? (
          <section className={mode === "both" ? "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900" : "space-y-4"}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100">
                <Receipt className="h-4 w-4 text-[#0f766e]" />
                Placement Fees &amp; Invoices
              </div>
            </div>

            {/* Summary KPI row */}
            <div className="mt-3 grid grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 dark:border-emerald-800/70 dark:bg-emerald-950/40">
                <div className="font-medium text-emerald-800 dark:text-emerald-300">Paid</div>
                <div className="mt-0.5 text-sm font-bold text-emerald-700 dark:text-emerald-200">
                  {formatInr(totalPaid)}
                </div>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 dark:border-amber-800/70 dark:bg-amber-950/40">
                <div className="font-medium text-amber-800 dark:text-amber-300">Invoiced / Pending</div>
                <div className="mt-0.5 text-sm font-bold text-amber-700 dark:text-amber-200">
                  {formatInr(totalPending)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950/40">
                <div className="font-medium text-slate-600 dark:text-slate-300">Draft</div>
                <div className="mt-0.5 text-sm font-bold text-slate-900 dark:text-slate-100">
                  {formatInr(totalDraft)}
                </div>
              </div>
            </div>

            {canManage ? (
              <form
                onSubmit={addFee}
                className="mt-3 grid gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-700 dark:bg-slate-950/40"
              >
                <input
                  value={invoiceNum}
                  onChange={(e) => setInvoiceNum(e.target.value)}
                  placeholder="Invoice # (optional)"
                  className={INPUT_CLS}
                />
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="Amount (₹) *"
                  className={INPUT_CLS}
                  required
                />
                <DatePicker
                  value={dueDate}
                  onChange={setDueDate}
                  placeholder="Due date"
                  aria-label="Due date"
                />
                <button
                  type="submit"
                  disabled={feeBusy}
                  className="rounded-xl bg-[#0f766e] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-60"
                >
                  {feeBusy ? "Saving…" : "Add fee"}
                </button>
                {jobs.length > 0 ? (
                  <select
                    value={selectedJobId}
                    onChange={(e) => {
                      setSelectedJobId(e.target.value);
                      setSelectedAppId("");
                    }}
                    className={`${INPUT_CLS} sm:col-span-1 lg:col-span-2`}
                    aria-label="Link job (optional)"
                  >
                    <option value="">Link job (optional)</option>
                    {jobs.map((j) => (
                      <option key={j.id} value={String(j.id)}>
                        {j.title}
                      </option>
                    ))}
                  </select>
                ) : null}
                {uniqueCandidates.length > 0 ? (
                  <select
                    value={selectedAppId}
                    onChange={(e) => setSelectedAppId(e.target.value)}
                    className={`${INPUT_CLS} sm:col-span-1 lg:col-span-2`}
                    aria-label="Link candidate application (optional)"
                  >
                    <option value="">Link candidate (optional)</option>
                    {uniqueCandidates
                      .filter((c) => !selectedJobId || String(c.job_id) === selectedJobId)
                      .map((c) => (
                        <option key={c.application_id} value={String(c.application_id)}>
                          {c.candidate_full_name || c.full_name || `Candidate #${c.candidate_id}`}
                          {c.job_title ? ` — ${c.job_title}` : ""}
                        </option>
                      ))}
                  </select>
                ) : null}
              </form>
            ) : null}

            {feesSwr.error ? (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                Failed to load placement fees.{" "}
                <button type="button" onClick={() => void feesSwr.mutate()} className="font-semibold underline">
                  Retry
                </button>
              </div>
            ) : feesSwr.isLoading ? (
              <div className="mt-3 space-y-2">
                <div className="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
                <div className="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
              </div>
            ) : (
              <div className="mt-3 space-y-2 text-xs">
                {fees.map((fee) => {
                  const isEditingInv = editingInvoiceId === fee.id;
                  const isBusy = busyFeeId === fee.id;
                  return (
                    <div
                      key={fee.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-950/40"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 font-bold text-slate-900 dark:text-slate-100">
                          <span>{formatInr(fee.amount_inr)}</span>
                          {isEditingInv ? (
                            <span className="inline-flex items-center gap-1">
                              <input
                                value={editingInvoiceVal}
                                onChange={(e) => setEditingInvoiceVal(e.target.value)}
                                placeholder="Invoice #"
                                className="h-7 w-32 rounded-lg border border-[#0f766e] bg-white px-2 text-xs font-normal dark:bg-slate-900"
                              />
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void updateFee(fee.id, {
                                    status: fee.status,
                                    invoice_number: editingInvoiceVal.trim() || null,
                                  })
                                }
                                className="rounded p-1 text-emerald-700 hover:bg-emerald-50"
                                aria-label="Save invoice number"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingInvoiceId(null)}
                                className="rounded p-1 text-slate-500 hover:bg-slate-100"
                                aria-label="Cancel invoice edit"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                              <span>{fee.invoice_number || "No invoice #"}</span>
                              {canManage ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingInvoiceId(fee.id);
                                    setEditingInvoiceVal(fee.invoice_number || "");
                                  }}
                                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-[#0f766e]"
                                  aria-label="Edit invoice number"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                              ) : null}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {fee.due_date ? `Due ${String(fee.due_date).slice(0, 10)}` : "No due date"}
                          {fee.job_title ? ` · ${fee.job_title}` : ""}
                          {fee.candidate_name ? ` · ${fee.candidate_name}` : ""}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {canManage ? (
                          <select
                            disabled={isBusy}
                            value={fee.status}
                            onChange={(e) =>
                              void updateFee(fee.id, { status: e.target.value as FeeRow["status"] })
                            }
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            <option value="draft">Draft</option>
                            <option value="invoiced">Invoiced</option>
                            <option value="paid">Paid</option>
                            <option value="cancelled">Cancelled</option>
                          </select>
                        ) : (
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                            {fee.status}
                          </span>
                        )}
                        {canManage ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label="Delete placement fee"
                            onClick={() => void deleteFee(fee)}
                            className="rounded-lg p-1 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {fees.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    No placement fees or invoices recorded yet.
                  </p>
                ) : null}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </>
  );
}
