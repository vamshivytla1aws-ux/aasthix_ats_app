"use client";

import React, { useState } from "react";
import useSWR from "swr";
import { Copy, ExternalLink, Link2, Receipt, Trash2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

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
  job_title?: string | null;
  candidate_name?: string | null;
};

export default function ClientPortalAndFeesPanel({
  clientId,
  canManage,
}: {
  clientId: number;
  canManage: boolean;
}) {
  const portalSwr = useSWR<{ invites: InviteRow[]; feedback: FeedbackRow[] }>(
    `/api/clients/${clientId}/portal`,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  const feesSwr = useSWR<{ fees: FeeRow[] }>(
    `/api/clients/${clientId}/placements`,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );

  const [label, setLabel] = useState("Hiring Manager Review");
  const [days, setDays] = useState("14");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [invoiceNum, setInvoiceNum] = useState("");
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  async function createInvite() {
    setMsg(null);
    const res = await apiFetchJson<{ path: string }>(`/api/clients/${clientId}/portal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, expires_days: Number(days) || 14 }),
    });
    const fullUrl = `${window.location.origin}${res.path}`;
    setCreatedUrl(fullUrl);
    await portalSwr.mutate();
  }

  async function revokeInvite(inviteId: number) {
    await apiFetchJson(`/api/clients/${clientId}/portal?invite_id=${inviteId}`, { method: "DELETE" });
    await portalSwr.mutate();
  }

  async function addFee(e: React.FormEvent) {
    e.preventDefault();
    if (!amount || Number(amount) < 0) return;
    await apiFetchJson(`/api/clients/${clientId}/placements`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invoice_number: invoiceNum.trim() || undefined,
        amount_inr: Number(amount),
        due_date: dueDate || null,
      }),
    });
    setInvoiceNum("");
    setAmount("");
    setDueDate("");
    setMsg("Placement fee added.");
    await feesSwr.mutate();
  }

  async function updateFeeStatus(feeId: number, status: FeeRow["status"]) {
    await apiFetchJson(`/api/clients/${clientId}/placements`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fee_id: feeId, status }),
    });
    await feesSwr.mutate();
  }

  const fees = feesSwr.data?.fees || [];
  const totalPaid = fees
    .filter((f) => f.status === "paid")
    .reduce((sum, f) => sum + Number(f.amount_inr || 0), 0);

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className={`${UI.enterprise.elevatedCard} p-6`}>
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ats-text)]">
          <Link2 className="h-4 w-4 text-[var(--ats-primary)]" />
          External Client Portal
        </div>
        <p className="mt-1 text-xs text-[var(--ats-text-muted)]">
          Share a secure, expiring link with hiring managers to shortlist, hold, or reject submitted candidates (no PII exposed).
        </p>

        {canManage ? (
          <div className="mt-4 flex flex-wrap gap-2">
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Portal label"
              className={UI.input + " flex-1 min-w-[160px] text-xs"}
            />
            <input
              type="number"
              min={1}
              max={90}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              className={UI.input + " w-20 text-xs"}
              aria-label="Expiry days"
            />
            <button type="button" onClick={() => void createInvite()} className={UI.primaryButton + " py-2 text-xs"}>
              Generate link
            </button>
          </div>
        ) : null}

        {createdUrl ? (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs">
            <div className="font-semibold text-emerald-800">Copy this link now (stored hashed only):</div>
            <div className="mt-1 flex items-center gap-2">
              <code className="truncate font-mono text-[11px] text-emerald-900">{createdUrl}</code>
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(createdUrl)}
                className="shrink-0 text-emerald-700 hover:text-emerald-900"
                aria-label="Copy portal link"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <a href={createdUrl} target="_blank" rel="noreferrer" className="shrink-0 text-emerald-700">
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        ) : null}

        <div className="mt-4 space-y-2 text-xs">
          {(portalSwr.data?.invites || []).map((inv) => (
            <div key={inv.id} className="flex items-center justify-between rounded-lg border border-[var(--ats-border)] px-3 py-2">
              <div>
                <div className="font-medium">{inv.label}</div>
                <div className="text-[11px] text-[var(--ats-text-muted)]">
                  {inv.revoked_at ? "Revoked" : `Expires ${new Date(inv.expires_at).toLocaleDateString("en-IN")}`}
                </div>
              </div>
              {canManage && !inv.revoked_at ? (
                <button
                  type="button"
                  onClick={() => void revokeInvite(inv.id)}
                  className="text-rose-600 hover:underline"
                >
                  Revoke
                </button>
              ) : null}
            </div>
          ))}
        </div>

        {(portalSwr.data?.feedback || []).length > 0 ? (
          <div className="mt-4 border-t border-[var(--ats-border)] pt-3">
            <div className="text-xs font-semibold text-[var(--ats-text)]">Recent client feedback</div>
            <ul className="mt-2 space-y-1.5 text-xs">
              {(portalSwr.data?.feedback || []).slice(0, 5).map((fb) => (
                <li key={fb.id} className="rounded-lg bg-[var(--ats-bg-panel)] px-3 py-2">
                  <span className="font-semibold">{fb.candidate_name}</span> ·{" "}
                  <span className="capitalize font-medium text-indigo-700">{fb.decision}</span>
                  {fb.comment ? <div className="text-[var(--ats-text-muted)]">{fb.comment}</div> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section className={`${UI.enterprise.elevatedCard} p-6`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ats-text)]">
            <Receipt className="h-4 w-4 text-[var(--ats-primary)]" />
            Placement Fees & Invoices
          </div>
          <span className="text-xs font-semibold text-emerald-700">
            Paid: ₹{totalPaid.toLocaleString("en-IN")}
          </span>
        </div>

        {canManage ? (
          <form onSubmit={addFee} className="mt-4 grid gap-2 sm:grid-cols-4">
            <input
              value={invoiceNum}
              onChange={(e) => setInvoiceNum(e.target.value)}
              placeholder="Invoice #"
              className={UI.input + " text-xs"}
            />
            <input
              type="number"
              min={0}
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Amount (₹)"
              className={UI.input + " text-xs"}
              required
            />
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className={UI.input + " text-xs"}
            />
            <button type="submit" className={UI.primaryButton + " py-2 text-xs"}>
              Add fee
            </button>
          </form>
        ) : null}
        {msg ? <div className="mt-2 text-xs text-emerald-700">{msg}</div> : null}

        <div className="mt-4 space-y-2 text-xs">
          {fees.map((fee) => (
            <div key={fee.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--ats-border)] px-3 py-2">
              <div>
                <div className="font-semibold">
                  ₹{Number(fee.amount_inr || 0).toLocaleString("en-IN")}{" "}
                  {fee.invoice_number ? `· ${fee.invoice_number}` : ""}
                </div>
                <div className="text-[11px] text-[var(--ats-text-muted)]">
                  {fee.due_date ? `Due ${String(fee.due_date).slice(0, 10)}` : "No due date"}
                  {fee.candidate_name ? ` · ${fee.candidate_name}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {canManage ? (
                  <select
                    value={fee.status}
                    onChange={(e) => void updateFeeStatus(fee.id, e.target.value as FeeRow["status"])}
                    className="rounded border border-[var(--ats-border)] bg-white px-2 py-1 text-xs"
                  >
                    <option value="draft">Draft</option>
                    <option value="invoiced">Invoiced</option>
                    <option value="paid">Paid</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                ) : (
                  <span className="capitalize font-medium">{fee.status}</span>
                )}
                {canManage ? (
                  <button
                    type="button"
                    aria-label="Delete placement fee"
                    onClick={async () => {
                      await apiFetchJson(`/api/clients/${clientId}/placements?fee_id=${fee.id}`, { method: "DELETE" });
                      await feesSwr.mutate();
                    }}
                    className="text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            </div>
          ))}
          {fees.length === 0 ? (
            <p className="text-xs text-[var(--ats-text-muted)]">No placement fees or invoices recorded yet.</p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
