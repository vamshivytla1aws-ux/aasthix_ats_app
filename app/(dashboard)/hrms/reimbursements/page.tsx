"use client";

import React, { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { Receipt, Trash2 } from "lucide-react";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import StatusBadge from "@/components/enterprise/StatusBadge";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
import { DatePicker } from "@/components/ui/DateTimeFields";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

type ClaimRow = {
  id: number;
  employee_id: number;
  employee_name: string;
  kind: "reimbursement" | "arrear" | "loan";
  category: string;
  title: string;
  amount_inr: number;
  incurred_date: string;
  status: "pending" | "approved" | "rejected" | "paid";
  repayment_months?: number | null;
};

export default function ReimbursementsPage() {
  const { data, error, isLoading, mutate } = useSWR<{
    claims: ClaimRow[];
    can_approve: boolean;
    current_user_id?: number;
  }>(
    "/api/hrms/reimbursements",
    dashboardFetcher,
    { revalidateOnFocus: false },
  );

  const [kind, setKind] = useState<"reimbursement" | "arrear" | "loan">("reimbursement");
  const [category, setCategory] = useState("travel");
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [incurredDate, setIncurredDate] = useState("");
  const [repaymentMonths, setRepaymentMonths] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  async function submitClaim(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetchJson("/api/hrms/reimbursements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          category,
          title,
          amount_inr: Number(amount),
          incurred_date: incurredDate || undefined,
          repayment_months: kind === "loan" && repaymentMonths ? Number(repaymentMonths) : null,
        }),
      });
      setTitle("");
      setAmount("");
      setIncurredDate("");
      setRepaymentMonths("");
      setMsg("Request submitted.");
      await mutate();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not submit request.");
    }
  }

  async function decide(id: number, status: "approved" | "rejected" | "paid") {
    setMsg(null);
    try {
      await apiFetchJson("/api/hrms/reimbursements", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status }),
      });
      setMsg(`Claim marked ${status}.`);
      await mutate();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not update claim.");
    }
  }

  async function removeClaim(id: number) {
    setDeleteBusy(true);
    setMsg(null);
    try {
      await apiFetchJson(`/api/hrms/reimbursements?id=${id}`, { method: "DELETE" });
      setMsg("Claim deleted.");
      setConfirmDeleteId(null);
      await mutate();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not delete claim.");
    } finally {
      setDeleteBusy(false);
    }
  }

  const claims = data?.claims || [];
  const canApprove = Boolean(data?.can_approve);
  const currentUserId = Number(data?.current_user_id || 0);

  return (
    <AccessGate permissionKey="leave.view_self">
      <ModulePageFrame
        title="Reimbursements, Arrears & Loans"
        subtitle="Submit expense claims, salary arrears, or loan requests and track approvals."
        metrics={
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <Receipt className="h-3.5 w-3.5 text-indigo-600" />
            {claims.length} request{claims.length === 1 ? "" : "s"}
          </span>
        }
        actions={
          <Link href="/hrms" className={UI.secondaryButton + " py-1.5 text-xs"}>
            ← HRMS Home
          </Link>
        }
      >
        <div className="space-y-4">
          <form onSubmit={submitClaim} className={UI.card + " p-5"}>
            <h2 className="text-sm font-semibold text-[var(--ats-text)]">Submit request</h2>
            <div className="mt-3 grid gap-3 md:grid-cols-6">
              <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className={UI.select + " text-xs"}>
                <option value="reimbursement">Reimbursement</option>
                <option value="arrear">Arrear</option>
                <option value="loan">Loan / Advance</option>
              </select>
              <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Category (travel)" className={UI.input + " text-xs"} />
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Description / title" className={UI.input + " md:col-span-2 text-xs"} required />
              <input type="number" min={1} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount ₹" className={UI.input + " text-xs"} required />
              <DatePicker value={incurredDate} onChange={setIncurredDate} placeholder="Incurred date" aria-label="Incurred date" />
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                {kind === "loan" ? (
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={repaymentMonths}
                    onChange={(e) => setRepaymentMonths(e.target.value)}
                    placeholder="Repayment months (e.g., 6)"
                    className={UI.input + " w-52 text-xs"}
                  />
                ) : null}
                {msg ? <span role="status" className="text-xs text-indigo-700">{msg}</span> : null}
              </div>
              <button type="submit" className={UI.primaryButton + " py-2 text-xs"}>Submit</button>
            </div>
          </form>

          <div className={UI.card + " overflow-x-auto"}>
            {error ? (
              <div className="p-6 text-sm text-rose-600">Failed to load claims.</div>
            ) : isLoading ? (
              <div className="p-6 text-sm text-slate-500">Loading claims…</div>
            ) : (
              <table className="w-full min-w-[780px] text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Employee</th>
                    <th className="px-4 py-3">Type / Category</th>
                    <th className="px-4 py-3">Title</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {claims.map((claim) => (
                    <tr key={claim.id} className="border-t border-[var(--ats-border)]">
                      <td className="px-4 py-2.5 text-xs font-medium">{claim.employee_name}</td>
                      <td className="px-4 py-2.5 text-xs capitalize">
                        {claim.kind} · <span className="text-[var(--ats-text-muted)]">{claim.category}</span>
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        {claim.title}
                        {claim.repayment_months ? (
                          <span className="ml-1 text-[var(--ats-text-muted)]">({claim.repayment_months} mo)</span>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 text-right text-xs font-semibold">
                        ₹{Number(claim.amount_inr || 0).toLocaleString("en-IN")}
                      </td>
                      <td className="px-4 py-2.5 text-xs">{String(claim.incurred_date || "").slice(0, 10)}</td>
                      <td className="px-4 py-2.5"><StatusBadge status={claim.status} /></td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center gap-2 text-xs">
                          {canApprove && Number(claim.employee_id) !== currentUserId && claim.status === "pending" ? (
                            <>
                              <button type="button" onClick={() => void decide(claim.id, "approved")} className="font-medium text-emerald-700 hover:underline">Approve</button>
                              <button type="button" onClick={() => void decide(claim.id, "rejected")} className="font-medium text-rose-600 hover:underline">Reject</button>
                            </>
                          ) : null}
                          {canApprove && Number(claim.employee_id) !== currentUserId && claim.status === "approved" ? (
                            <button type="button" onClick={() => void decide(claim.id, "paid")} className="font-medium text-indigo-700 hover:underline">Mark paid</button>
                          ) : null}
                          {claim.status === "pending" || (canApprove && claim.status === "rejected") ? (
                            <button
                              type="button"
                              aria-label="Delete claim"
                              onClick={() => setConfirmDeleteId(claim.id)}
                              className="text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {claims.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-sm text-[var(--ats-text-muted)]">
                        No reimbursements, arrears, or loan requests yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </ModulePageFrame>
      <ConfirmDialog
        open={confirmDeleteId != null}
        title="Delete claim?"
        description="This permanently removes the reimbursement, arrear, or loan request."
        confirmLabel="Delete claim"
        destructive
        busy={deleteBusy}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={() => confirmDeleteId != null ? removeClaim(confirmDeleteId) : undefined}
      />
    </AccessGate>
  );
}
