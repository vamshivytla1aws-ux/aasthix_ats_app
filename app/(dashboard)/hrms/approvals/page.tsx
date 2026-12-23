"use client";

import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

type ApprovalsData = {
  counts: { leave: number; wfh: number; corrections: number; reimbursements: number; bank_changes: number; exits: number; total: number };
  leave: Array<{ id: number; employee_name: string; leave_type: string; from_date: string; to_date: string; total_days: number; lop_days: number; reason?: string }>;
  wfh: Array<{ id: number; employee_name: string; from_date: string; to_date: string; reason?: string }>;
  corrections: Array<{ id: number; employee_name: string; attendance_date: string; reason?: string }>;
  reimbursements: Array<{ id: number; employee_name: string; kind: string; title: string; amount_inr: number; incurred_date: string }>;
  bank_changes: Array<{ id: number; user_id: number; employee_name: string; pending_fields: string[]; masked_preview: Record<string, string> }>;
  exits: Array<{ id: number; employee_name: string; notice_end_date?: string; final_settlement_status?: string; resignation_reason?: string }>;
};

export default function HrmsApprovalsPage() {
  const { data, error, isLoading, mutate } = useSWR<ApprovalsData>("/api/hrms/approvals", dashboardFetcher, { revalidateOnFocus: false });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  async function decide(key: string, fn: () => Promise<unknown>, okText: string) {
    setBusyKey(key);
    setMsg(null);
    try {
      await fn();
      setMsg({ text: okText, tone: "ok" });
      await mutate();
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : "Action failed.", tone: "err" });
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <AccessGate permissionKey="dashboard.view">
      <ModulePageFrame
        title="HRMS Approvals Inbox"
        subtitle="Review pending leave, WFH, attendance corrections, bank/ID updates, claims, and exits in one queue."
        actions={<Link href="/hrms" className={UI.secondaryButton + " py-1.5 text-xs"}>← HRMS Home</Link>}
      >
        {msg ? (
          <div role="status" className={`mb-4 rounded-xl border px-3 py-2 text-sm ${msg.tone === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-rose-300 bg-rose-50 text-rose-900"}`}>
            {msg.text}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">Unable to load approvals queue.</p>
        ) : isLoading || !data ? (
          <p className="text-sm text-[var(--ats-text-muted)]">Loading pending approvals…</p>
        ) : (
          <div className="space-y-6">
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[
                ["Leave", data.counts.leave],
                ["WFH", data.counts.wfh],
                ["Corrections", data.counts.corrections],
                ["Bank / ID", data.counts.bank_changes],
                ["Claims", data.counts.reimbursements],
                ["Exits", data.counts.exits],
              ].map(([label, count]) => (
                <div key={String(label)} className={UI.card + " p-3"}>
                  <div className="text-[11px] uppercase text-[var(--ats-text-soft)]">{label}</div>
                  <div className="mt-1 text-xl font-semibold">{count}</div>
                </div>
              ))}
            </div>

            {data.counts.total === 0 ? (
              <div className={UI.card + " p-8 text-center text-sm text-[var(--ats-text-muted)]"}>All caught up — zero pending HRMS approvals.</div>
            ) : null}

            {data.bank_changes.length > 0 ? (
              <section className={UI.card + " p-4 space-y-3"}>
                <h2 className="font-semibold">Bank &amp; Statutory ID Changes ({data.bank_changes.length})</h2>
                {data.bank_changes.map((item) => (
                  <div key={item.user_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ats-border)] p-3 text-sm">
                    <div>
                      <p className="font-medium">{item.employee_name}</p>
                      <p className="text-xs text-[var(--ats-text-muted)]">
                        Fields: {item.pending_fields.join(", ")} · {Object.entries(item.masked_preview || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(" · ")}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void decide(`bank-a-${item.user_id}`, () => apiFetchJson("/api/hrms/approvals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "bank_change", userId: item.user_id, decision: "approved" }) }), "Bank/ID change approved.")}
                        className={UI.primaryButton + " py-1.5 text-xs"}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void decide(`bank-r-${item.user_id}`, () => apiFetchJson("/api/hrms/approvals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "bank_change", userId: item.user_id, decision: "rejected" }) }), "Bank/ID change rejected.")}
                        className={UI.secondaryButton + " py-1.5 text-xs"}
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}

            {data.leave.length > 0 ? (
              <section className={UI.card + " p-4 space-y-3"}>
                <h2 className="font-semibold">Leave Requests ({data.leave.length})</h2>
                {data.leave.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ats-border)] p-3 text-sm">
                    <div>
                      <p className="font-medium">{item.employee_name} · <span className="capitalize">{item.leave_type}</span> ({item.total_days}d{Number(item.lop_days) > 0 ? `, ${item.lop_days}d LOP` : ""})</p>
                      <p className="text-xs text-[var(--ats-text-muted)]">{String(item.from_date).slice(0, 10)} → {String(item.to_date).slice(0, 10)}{item.reason ? ` · ${item.reason}` : ""}</p>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`lv-a-${item.id}`, () => apiFetchJson(`/api/leave/requests/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "approved" }) }), "Leave approved.")} className={UI.primaryButton + " py-1.5 text-xs"}>Approve</button>
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`lv-r-${item.id}`, () => apiFetchJson(`/api/leave/requests/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "rejected" }) }), "Leave rejected.")} className={UI.secondaryButton + " py-1.5 text-xs"}>Reject</button>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}

            {data.wfh.length > 0 ? (
              <section className={UI.card + " p-4 space-y-3"}>
                <h2 className="font-semibold">WFH Requests ({data.wfh.length})</h2>
                {data.wfh.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ats-border)] p-3 text-sm">
                    <div>
                      <p className="font-medium">{item.employee_name}</p>
                      <p className="text-xs text-[var(--ats-text-muted)]">{String(item.from_date).slice(0, 10)} → {String(item.to_date).slice(0, 10)}{item.reason ? ` · ${item.reason}` : ""}</p>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`wfh-a-${item.id}`, () => apiFetchJson("/api/hrms/wfh-requests", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, decision: "approved" }) }), "WFH approved.")} className={UI.primaryButton + " py-1.5 text-xs"}>Approve</button>
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`wfh-r-${item.id}`, () => apiFetchJson("/api/hrms/wfh-requests", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, decision: "rejected" }) }), "WFH rejected.")} className={UI.secondaryButton + " py-1.5 text-xs"}>Reject</button>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}

            {data.corrections.length > 0 ? (
              <section className={UI.card + " p-4 space-y-3"}>
                <h2 className="font-semibold">Attendance Corrections ({data.corrections.length})</h2>
                {data.corrections.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ats-border)] p-3 text-sm">
                    <div>
                      <p className="font-medium">{item.employee_name} · {String(item.attendance_date).slice(0, 10)}</p>
                      <p className="text-xs text-[var(--ats-text-muted)]">{item.reason || "No reason supplied"}</p>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`ac-a-${item.id}`, () => apiFetchJson("/api/hrms/attendance-corrections", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, decision: "approved" }) }), "Correction approved.")} className={UI.primaryButton + " py-1.5 text-xs"}>Approve</button>
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`ac-r-${item.id}`, () => apiFetchJson("/api/hrms/attendance-corrections", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, decision: "rejected" }) }), "Correction rejected.")} className={UI.secondaryButton + " py-1.5 text-xs"}>Reject</button>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}

            {data.reimbursements.length > 0 ? (
              <section className={UI.card + " p-4 space-y-3"}>
                <h2 className="font-semibold">Reimbursements &amp; Loans ({data.reimbursements.length})</h2>
                {data.reimbursements.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ats-border)] p-3 text-sm">
                    <div>
                      <p className="font-medium">{item.employee_name} · {item.title}</p>
                      <p className="text-xs text-[var(--ats-text-muted)] capitalize">{item.kind} · ₹{Number(item.amount_inr || 0).toLocaleString("en-IN")} · {String(item.incurred_date || "").slice(0, 10)}</p>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`rm-a-${item.id}`, () => apiFetchJson("/api/hrms/reimbursements", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, status: "approved" }) }), "Claim approved.")} className={UI.primaryButton + " py-1.5 text-xs"}>Approve</button>
                      <button type="button" disabled={busyKey !== null} onClick={() => void decide(`rm-r-${item.id}`, () => apiFetchJson("/api/hrms/reimbursements", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, status: "rejected" }) }), "Claim rejected.")} className={UI.secondaryButton + " py-1.5 text-xs"}>Reject</button>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}

            {data.exits.length > 0 ? (
              <section className={UI.card + " p-4 space-y-3"}>
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold">Active Exit Workflows ({data.exits.length})</h2>
                  <Link href="/hrms/onboarding-exit" className="text-xs text-teal-700 underline">Manage exits →</Link>
                </div>
                {data.exits.map((item) => (
                  <div key={item.id} className="rounded-xl border border-[var(--ats-border)] p-3 text-sm">
                    <p className="font-medium">{item.employee_name}</p>
                    <p className="text-xs text-[var(--ats-text-muted)]">
                      Last working day: {item.notice_end_date ? String(item.notice_end_date).slice(0, 10) : "TBD"} · Settlement: {item.final_settlement_status || "pending"}
                      {item.resignation_reason ? ` · ${item.resignation_reason}` : ""}
                    </p>
                  </div>
                ))}
              </section>
            ) : null}
          </div>
        )}
      </ModulePageFrame>
    </AccessGate>
  );
}
