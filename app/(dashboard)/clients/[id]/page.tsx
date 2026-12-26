"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Briefcase,
  Copy,
  ExternalLink,
  Lock,
  Pencil,
  Phone,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import AccessGate from "@/components/AccessGate";
import AgreementExpiryCell from "@/components/AgreementExpiryCell";
import ClientModal, { type ClientContact, type ClientRow } from "@/components/ClientModal";
import ClientPortalAndFeesPanel from "@/components/clients/ClientPortalAndFeesPanel";
import Toast from "@/components/Toast";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { sanitizeHttpUrl } from "@/lib/security";
import { useAuthSession } from "@/lib/useAuthSession";

type DetailTab = "jobs" | "candidates" | "portal" | "fees";

type LinkedJob = {
  id: number;
  title: string;
  company?: string | null;
  location?: string | null;
  status?: string | null;
  created_at?: string;
};

type CandidateApplied = {
  application_id: number;
  candidate_id: number;
  job_id?: number;
  stage?: string | null;
  updated_at?: string | null;
  candidate_full_name?: string | null;
  full_name?: string | null;
  candidate_name?: string | null;
  candidate_email?: string | null;
  job_title?: string | null;
};

type DetailResponse = {
  client: ClientRow;
  linked_counts?: {
    jobs: number;
    open_jobs: number;
    unpaid_fees: number;
    total_fees: number;
    paid_fees_inr: number;
    pending_fees_inr: number;
  };
  jobs: LinkedJob[];
  candidates_applied: CandidateApplied[];
};

function initials(name: string): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "CL";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function formatClientDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(t)) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(t));
}

function formatInr(amount: number | undefined): string {
  return `₹${Math.round(Number.isFinite(Number(amount)) ? Number(amount) : 0).toLocaleString("en-IN")}`;
}

function safeTelHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

function stageBadgeCls(stage: string | null | undefined): string {
  const s = String(stage || "").toLowerCase();
  if (s.includes("select") || s.includes("offer") || s.includes("join")) {
    return "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-800";
  }
  if (s.includes("interview")) {
    return "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-200 dark:border-sky-800";
  }
  if (s.includes("screen")) {
    return "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800";
  }
  if (s.includes("reject") || s.includes("fail")) {
    return "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800";
  }
  return "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700";
}

function computeAgreementProgress(startIso?: string | null, endIso?: string | null): number | null {
  if (!startIso || !endIso) return null;
  const s = Date.parse(`${startIso.slice(0, 10)}T00:00:00Z`);
  const e = Date.parse(`${endIso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return null;
  const pct = ((Date.now() - s) / (e - s)) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export default function ClientDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const clientId = Number(params?.id);
  const { data: sessionData } = useAuthSession();

  const [data, setData] = useState<DetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [activeTab, setActiveTab] = useState<DetailTab>("candidates");
  const [candQuery, setCandQuery] = useState("");
  const [stageFilter, setStageFilter] = useState("all");
  const [toast, setToast] = useState<{ message: string; variant: "success" | "error" } | null>(null);

  const canManageRole = useMemo(() => {
    if (!sessionData) return false;
    const role = String(sessionData.user?.role || "").toLowerCase();
    return (
      role === "admin" ||
      role === "workspace_owner" ||
      role === "owner" ||
      sessionData.permissions?.["vendors.manage"] === true
    );
  }, [sessionData]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetchJson<DetailResponse>(`/api/clients/${clientId}`);
      setData(res);
    } catch (problem) {
      setData(null);
      setError(problem instanceof Error ? problem.message : "Could not load client.");
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    if (Number.isSafeInteger(clientId) && clientId > 0) void load();
  }, [clientId, load]);

  const contacts: ClientContact[] = useMemo(
    () => (Array.isArray(data?.client?.contacts) ? data!.client.contacts! : []),
    [data]
  );

  const allEmails = useMemo(
    () => contacts.map((sp) => String(sp.email || "").trim()).filter(Boolean),
    [contacts]
  );

  const filteredCandidates = useMemo(() => {
    const list = data?.candidates_applied || [];
    const q = candQuery.trim().toLowerCase();
    return list.filter((row) => {
      if (stageFilter !== "all" && String(row.stage || "").toLowerCase() !== stageFilter.toLowerCase()) {
        return false;
      }
      if (q) {
        const nm = row.candidate_full_name || row.full_name || row.candidate_name || "";
        return [nm, row.candidate_email, row.job_title, row.stage].some(
          (val) => val && String(val).toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data?.candidates_applied, candQuery, stageFilter]);

  const stageOptions = useMemo(() => {
    const set = new Set<string>();
    for (const row of data?.candidates_applied || []) {
      if (row.stage) set.add(row.stage);
    }
    return [...set];
  }, [data?.candidates_applied]);

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setToast({ message: `Copied ${label}.`, variant: "success" });
    } catch {
      setToast({ message: "Clipboard permission denied.", variant: "error" });
    }
  }

  async function onDelete() {
    if (!data?.client) return;
    if (
      typeof window !== "undefined" &&
      !(await appConfirm(`Delete client "${data.client.name}"? Open jobs or unpaid fees will block deletion.`))
    ) {
      return;
    }
    try {
      await apiFetchJson(`/api/clients/${clientId}`, { method: "DELETE" });
      router.push("/clients");
    } catch (e) {
      setToast({
        message: e instanceof ApiError ? e.message : (e as Error)?.message || "Delete failed.",
        variant: "error",
      });
    }
  }

  const c = data?.client;
  const counts = data?.linked_counts;
  const editable = Boolean(canManageRole && c && c.can_edit !== false);
  const safeWebsite = c?.website ? sanitizeHttpUrl(c.website) : null;
  const agreementPct = c?.agreement_enabled
    ? computeAgreementProgress(c.agreement_start_date, c.agreement_end_date)
    : null;
  const inInterviewCount = (data?.candidates_applied || []).filter((r) =>
    String(r.stage || "").toLowerCase().includes("interview")
  ).length;

  return (
    <AccessGate permissionKey="vendors.view">
      {toast ? (
        <Toast
          message={toast.message}
          variant={toast.variant}
          onClose={() => setToast(null)}
          autoHideMs={3800}
        />
      ) : null}

      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
          <Link
            href="/clients"
            className="inline-flex items-center gap-1 font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Clients
          </Link>
          <span>/</span>
          <span className="text-slate-800 dark:text-slate-200">{c?.name || `Client #${clientId}`}</span>
        </div>

        {!Number.isSafeInteger(clientId) || clientId < 1 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            Invalid client id.
          </div>
        ) : loading ? (
          <div className="space-y-4">
            <div className="h-44 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
            <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
          </div>
        ) : !c ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50/80 p-6 dark:border-rose-900 dark:bg-rose-950/40">
            <p role="alert" className="text-sm font-medium text-rose-900 dark:text-rose-200">
              {error || "Client unavailable."}
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => void load()}
                className="rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700"
              >
                Retry
              </button>
              <Link
                href="/clients"
                className="rounded-xl bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white"
              >
                Back to clients
              </Link>
            </div>
          </div>
        ) : (
          <>
            <ClientModal
              open={editing}
              mode="edit"
              initial={c}
              onClose={() => setEditing(false)}
              onSaved={() => {
                setEditing(false);
                setToast({ message: `Updated "${c.name}".`, variant: "success" });
                void load();
              }}
            />

            {/* Hero Header Card */}
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#0d3b38] text-sm font-bold text-white">
                    {initials(c.name)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">{c.name}</h1>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                          String(c.status || "Active").toLowerCase() !== "inactive"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                            : "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        {c.status || "Active"}
                      </span>
                      {canManageRole && c.can_edit === false ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          <Lock className="h-3 w-3" />
                          Read-only
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span>{c.industry || "Industry not set"}</span>
                      <span>·</span>
                      <span>{c.service_type || "Service type not set"}</span>
                      {safeWebsite ? (
                        <>
                          <span>·</span>
                          <a
                            href={safeWebsite}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-[#0f766e] hover:underline dark:text-teal-400"
                          >
                            {c.website}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </>
                      ) : null}
                      {c.owner_name ? (
                        <>
                          <span>·</span>
                          <span>
                            Owner: <strong className="text-slate-700 dark:text-slate-200">{c.owner_name}</strong>
                          </span>
                        </>
                      ) : null}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href="/jobs?new=1"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#0d5f59]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add job
                  </Link>
                  {allEmails.length > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(allEmails.join(", "), `${allEmails.length} SPOC email(s)`)
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copy SPOC emails
                    </button>
                  ) : null}
                  {editable ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setEditing(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDelete()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </>
                  ) : null}
                </div>
              </div>

              {/* 4 Real KPI Tiles */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Open Jobs
                  </div>
                  <div className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">
                    {counts?.open_jobs ?? c.open_job_count ?? 0}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {counts?.jobs ?? c.job_count ?? 0} total roles
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Active Candidates
                  </div>
                  <div className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">
                    {data.candidates_applied?.length || 0}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#0f766e] dark:text-teal-400">
                    {inInterviewCount} in interview
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Paid Fees (INR)
                  </div>
                  <div className="mt-1 text-xl font-bold text-emerald-700 dark:text-emerald-400">
                    {formatInr(counts?.paid_fees_inr ?? c.paid_fees_inr)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                    {formatInr(counts?.pending_fees_inr ?? c.pending_fees_inr)} pending
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Agreement Renewal
                  </div>
                  <AgreementExpiryCell row={c} />
                </div>
              </div>
            </div>

            {/* 2-Column Sticky Rail + Tabbed Workspace */}
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              {/* Left Rail */}
              <div className="space-y-4 lg:sticky lg:top-4 lg:col-span-4">
                <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                      Agreement Window
                    </h2>
                    {agreementPct !== null ? (
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                        {agreementPct}% elapsed
                      </span>
                    ) : null}
                  </div>
                  {agreementPct !== null ? (
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                      <div
                        className={`h-full rounded-full ${
                          agreementPct >= 85 ? "bg-amber-500" : "bg-[#0f766e]"
                        }`}
                        style={{ width: `${agreementPct}%` }}
                      />
                    </div>
                  ) : null}
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="text-slate-500 dark:text-slate-400">Start Date</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {formatClientDate(c.agreement_start_date)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500 dark:text-slate-400">End Date</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {formatClientDate(c.agreement_end_date)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500 dark:text-slate-400">Renewal Notice</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {c.renewal_notice_days ?? 30} days prior
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500 dark:text-slate-400">Tracking</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {c.agreement_enabled ? "Enabled" : "Disabled"}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4 text-xs shadow-sm dark:border-slate-800 dark:bg-slate-900">
                  <h2 className="font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    Commercials &amp; Address
                  </h2>
                  <div className="flex justify-between gap-2 border-b border-slate-100 py-1.5 dark:border-slate-800">
                    <span className="text-slate-500 dark:text-slate-400">Invoice Terms</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {c.invoice_days ? `Net ${c.invoice_days} days` : "—"}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-slate-100 py-1.5 dark:border-slate-800">
                    <span className="text-slate-500 dark:text-slate-400">Fee Model</span>
                    <span className="text-right font-semibold text-slate-900 dark:text-slate-100">
                      {c.commercials || "—"}
                    </span>
                  </div>
                  <div className="pt-1">
                    <div className="text-slate-500 dark:text-slate-400">Address</div>
                    <div className="mt-0.5 whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                      {c.address || "—"}
                    </div>
                  </div>
                  {c.remarks ? (
                    <div className="pt-2">
                      <div className="text-slate-500 dark:text-slate-400">Remarks</div>
                      <div className="mt-0.5 whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                        {c.remarks}
                      </div>
                    </div>
                  ) : null}
                </section>

                <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                      SPOC Contacts ({contacts.length})
                    </h2>
                    {allEmails.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => void copyText(allEmails.join(", "), "all SPOC emails")}
                        className="text-[11px] font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
                      >
                        Copy all
                      </button>
                    ) : null}
                  </div>
                  {contacts.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">No SPOC contacts added yet.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {contacts.map((sp, i) => (
                        <div
                          key={sp.id ?? `${sp.name}-${i}`}
                          className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-700 dark:bg-slate-950/40"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-900 dark:text-slate-100">{sp.name}</span>
                            {i === 0 ? (
                              <span className="rounded-md bg-[#e6f4f1] px-1.5 py-0.5 text-[10px] font-semibold text-[#0f766e] dark:bg-teal-950/60 dark:text-teal-300">
                                Primary
                              </span>
                            ) : null}
                          </div>
                          {sp.designation ? (
                            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              {sp.designation}
                            </div>
                          ) : null}
                          {sp.email ? (
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-slate-700 dark:text-slate-300">{sp.email}</span>
                              <button
                                type="button"
                                onClick={() => void copyText(sp.email!, "email")}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-[#0f766e] hover:bg-[#e6f4f1] dark:border-slate-700 dark:bg-slate-900 dark:text-teal-300"
                              >
                                <Copy className="h-2.5 w-2.5" />
                                Copy
                              </button>
                            </div>
                          ) : null}
                          {sp.phone ? (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-700 dark:text-slate-300">{sp.phone}</span>
                              <a
                                href={safeTelHref(sp.phone)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-[#0f766e] hover:bg-[#e6f4f1] dark:border-slate-700 dark:bg-slate-900 dark:text-teal-300"
                              >
                                <Phone className="h-2.5 w-2.5" />
                                Call
                              </a>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              {/* Right Tabbed Workspace */}
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-8 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-slate-200 px-4 pt-2 dark:border-slate-800">
                  {(
                    [
                      { key: "jobs", label: `Overview & Jobs (${data.jobs?.length || 0})` },
                      { key: "candidates", label: `Candidates Applied (${data.candidates_applied?.length || 0})` },
                      { key: "portal", label: "Client Portal" },
                      { key: "fees", label: `Placement Fees` },
                    ] as Array<{ key: DetailTab; label: string }>
                  ).map((t) => {
                    const active = activeTab === t.key;
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => setActiveTab(t.key)}
                        className={`border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                          active
                            ? "border-[#0f766e] text-[#0f766e] dark:border-teal-400 dark:text-teal-300"
                            : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                        }`}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>

                <div className="p-4 sm:p-5">
                  {activeTab === "jobs" ? (
                    <div className="space-y-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          Linked Jobs
                        </span>
                        <Link
                          href="/jobs?new=1"
                          className="inline-flex items-center gap-1 rounded-lg bg-[#e6f4f1] px-2.5 py-1 font-semibold text-[#0f766e] hover:bg-[#d5ece7] dark:bg-teal-950/60 dark:text-teal-300"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          New role
                        </Link>
                      </div>
                      {data.jobs?.length ? (
                        <div className="space-y-2">
                          {data.jobs.map((job) => (
                            <Link
                              key={job.id}
                              href={`/jobs/${job.id}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 transition hover:border-[#0f766e]/40 hover:bg-[#f2faf8] dark:border-slate-700 dark:bg-slate-950/40 dark:hover:border-teal-700"
                            >
                              <div className="flex items-center gap-2.5">
                                <Briefcase className="h-4 w-4 text-[#0f766e] dark:text-teal-400" />
                                <div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {job.title}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {[job.location, job.company].filter(Boolean).join(" · ") || "—"}
                                  </div>
                                </div>
                              </div>
                              <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                                {job.status || "Open"}
                              </span>
                            </Link>
                          ))}
                        </div>
                      ) : (
                        <p className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                          No visible jobs are linked to this client yet.
                        </p>
                      )}
                    </div>
                  ) : null}

                  {activeTab === "candidates" ? (
                    <div className="space-y-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative min-w-[200px] flex-1">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                          <input
                            type="search"
                            value={candQuery}
                            onChange={(e) => setCandQuery(e.target.value)}
                            placeholder="Search candidate, email, or role…"
                            className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs outline-none focus:border-[#0f766e] focus:bg-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          />
                        </div>
                        <select
                          aria-label="Filter by stage"
                          value={stageFilter}
                          onChange={(e) => setStageFilter(e.target.value)}
                          className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                        >
                          <option value="all">All stages</option>
                          {stageOptions.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>

                      {filteredCandidates.length > 0 ? (
                        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                          <table className="min-w-[580px] w-full border-collapse text-left">
                            <thead>
                              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                                <th className="px-3 py-2.5">Candidate</th>
                                <th className="px-3 py-2.5">Role</th>
                                <th className="px-3 py-2.5">Stage</th>
                                <th className="px-3 py-2.5">Updated</th>
                                <th className="px-3 py-2.5 text-right">Profile</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                              {filteredCandidates.map((row) => {
                                const displayName =
                                  row.candidate_full_name ||
                                  row.full_name ||
                                  row.candidate_name ||
                                  `Candidate #${row.candidate_id}`;
                                return (
                                  <tr key={row.application_id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                                    <td className="px-3 py-2.5">
                                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                                        {displayName}
                                      </div>
                                      {row.candidate_email ? (
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                          {row.candidate_email}
                                        </div>
                                      ) : null}
                                    </td>
                                    <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300">
                                      {row.job_title || "—"}
                                    </td>
                                    <td className="px-3 py-2.5">
                                      <span
                                        className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${stageBadgeCls(
                                          row.stage
                                        )}`}
                                      >
                                        {row.stage || "Applied"}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2.5 text-slate-500 dark:text-slate-400">
                                      {row.updated_at ? formatClientDate(row.updated_at) : "—"}
                                    </td>
                                    <td className="px-3 py-2.5 text-right">
                                      <Link
                                        href={`/candidates/${row.candidate_id}?application=${row.application_id}`}
                                        className="font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
                                      >
                                        Open ↗
                                      </Link>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                          {data.candidates_applied?.length
                            ? "No candidates match your filter."
                            : "No visible candidates have applied to this client's jobs yet."}
                        </p>
                      )}
                    </div>
                  ) : null}

                  {activeTab === "portal" ? (
                    <ClientPortalAndFeesPanel
                      clientId={clientId}
                      canManage={editable}
                      mode="portal"
                    />
                  ) : null}

                  {activeTab === "fees" ? (
                    <ClientPortalAndFeesPanel
                      clientId={clientId}
                      canManage={editable}
                      mode="fees"
                      jobs={data.jobs}
                      candidates={data.candidates_applied}
                      onFeesChanged={() => void load()}
                    />
                  ) : null}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </AccessGate>
  );
}
