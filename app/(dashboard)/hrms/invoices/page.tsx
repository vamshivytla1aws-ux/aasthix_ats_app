"use client";

import React, { useEffect, useMemo, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import useSWR from "swr";
import { Download, Eye, FileSpreadsheet, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
import { DatePicker } from "@/components/ui/DateTimeFields";

type Party = {
  name: string;
  addressLines: string[];
  gstin: string;
  stateName: string;
  stateCode: string;
};

type Profile = {
  id: number;
  full_name: string;
  role_label: string;
  date_of_joining: string | null;
  monthly_billing_inr: number;
  hsn_sac: string;
  gst_rate_percent: number;
  seller: Party;
  consignee: Party;
  buyer: Party;
  bank_name: string | null;
  account_holder_name: string | null;
  account_number_masked: string | null;
  account_number?: string | null;
  ifsc_code: string | null;
  branch_name: string | null;
  pan_masked: string | null;
  pan?: string | null;
  uan_masked: string | null;
  uan_number?: string | null;
  has_bank_details: boolean;
  is_active: boolean;
};

type InvoiceRow = {
  id: number;
  profile_id: number;
  employee_name: string;
  invoice_number: string;
  invoice_date: string;
  billing_month: number;
  billing_year: number;
  days_in_month: number;
  absent_days: number;
  worked_days: number;
  monthly_billing_inr: number;
  daily_rate_inr: number;
  taxable_amount_inr: number;
  gst_rate_percent: number;
  igst_amount_inr: number;
  total_amount_inr: number;
  amount_in_words: string;
  tax_in_words: string;
  description: string;
};

type InvoicesPayload = {
  profiles: Profile[];
  invoices: InvoiceRow[];
  nextInvoiceNumber: string;
  migration_required?: boolean;
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function inr(v: number) {
  return `₹${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function getDaysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function defaultInvoiceDate(year: number, month: number) {
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-15`;
}

function preDojAbsentSuggestion(doj: string | null | undefined, year: number, month: number) {
  if (!doj) return 0;
  const clean = doj.slice(0, 10);
  const [jy, jm, jd] = clean.split("-").map(Number);
  if (jy === year && jm === month && jd > 1) {
    return Math.min(getDaysInMonth(year, month), jd - 1);
  }
  return 0;
}

export default function HrmsClientInvoicesPage() {
  const meSwr = useSWR<{ user?: { role?: string } }>("/api/auth/me", dashboardFetcher, { revalidateOnFocus: false });
  const role = String(meSwr.data?.user?.role || "").toLowerCase();
  const isAdmin = role === "admin" || role === "workspace_owner";

  const [revealBank, setRevealBank] = useState(false);
  const { data, error, isLoading, mutate } = useSWR<InvoicesPayload>(
    isAdmin ? `/api/hrms/invoices${revealBank ? "?reveal=1" : ""}` : null,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );

  const [profileId, setProfileId] = useState<string>("");
  const [month, setMonth] = useState<number>(12);
  const [year, setYear] = useState<number>(2026);
  const [absentDays, setAbsentDays] = useState<string>("0");
  const [invoiceNumber, setInvoiceNumber] = useState<string>("");
  const [invoiceDate, setInvoiceDate] = useState<string>(defaultInvoiceDate(2026, 12));
  const [descriptionOverride, setDescriptionOverride] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  // Profile editor state
  const [editingProfile, setEditingProfile] = useState<Partial<Profile> | null>(null);
  const [isNewProfile, setIsNewProfile] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);

  const profiles = useMemo(() => data?.profiles || [], [data?.profiles]);
  const invoices = useMemo(() => data?.invoices || [], [data?.invoices]);
  const selectedProfile = useMemo(
    () => profiles.find((p) => String(p.id) === profileId) || null,
    [profiles, profileId],
  );

  useEffect(() => {
    if (!profileId && profiles.length > 0) {
      const first = profiles[0];
      setProfileId(String(first.id));
      const suggested = preDojAbsentSuggestion(first.date_of_joining, year, month);
      setAbsentDays(String(suggested));
    }
  }, [profiles, profileId, year, month]);

  useEffect(() => {
    if (data?.nextInvoiceNumber && !invoiceNumber) {
      setInvoiceNumber(data.nextInvoiceNumber);
    }
  }, [data?.nextInvoiceNumber, invoiceNumber]);

  function onSelectPeriod(nextMonth: number, nextYear: number, nextProfileId = profileId) {
    setMonth(nextMonth);
    setYear(nextYear);
    setInvoiceDate(defaultInvoiceDate(nextYear, nextMonth));
    const prof = profiles.find((p) => String(p.id) === nextProfileId);
    setAbsentDays(String(preDojAbsentSuggestion(prof?.date_of_joining, nextYear, nextMonth)));
  }

  const previewCalc = useMemo(() => {
    if (!selectedProfile) return null;
    const days = getDaysInMonth(year, month);
    const abs = Math.max(0, Math.min(days, Number(absentDays) || 0));
    const worked = Math.round((days - abs) * 100) / 100;
    const monthlyPaise = Math.round(selectedProfile.monthly_billing_inr * 100);
    const taxablePaise = abs === 0 ? monthlyPaise : Math.round((monthlyPaise * worked) / days);
    const igstPaise = Math.round((taxablePaise * selectedProfile.gst_rate_percent) / 100);
    return {
      days,
      absent: abs,
      worked,
      dailyRate: selectedProfile.monthly_billing_inr / days,
      taxable: taxablePaise / 100,
      igst: igstPaise / 100,
      total: (taxablePaise + igstPaise) / 100,
      preDojHint: preDojAbsentSuggestion(selectedProfile.date_of_joining, year, month),
    };
  }, [selectedProfile, year, month, absentDays]);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProfile) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiFetchJson<{ invoice: InvoiceRow; nextInvoiceNumber: string }>("/api/hrms/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: selectedProfile.id,
          month,
          year,
          absentDays: Number(absentDays || 0),
          invoiceNumber: invoiceNumber.trim() || undefined,
          invoiceDate: invoiceDate || undefined,
          descriptionOverride: descriptionOverride.trim() || undefined,
        }),
      });
      setInvoiceNumber(res.nextInvoiceNumber || "");
      setDescriptionOverride("");
      setMsg({ text: `Generated ${res.invoice.invoice_number} (${inr(res.invoice.total_amount_inr)}).`, tone: "ok" });
      await mutate();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Failed to generate invoice.", tone: "err" });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(inv: InvoiceRow) {
    if (!(await appConfirm(`Delete invoice ${inv.invoice_number} for ${inv.employee_name}? You can regenerate it afterwards.`))) {
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await apiFetchJson(`/api/hrms/invoices/${inv.id}`, { method: "DELETE" });
      setMsg({ text: `Deleted ${inv.invoice_number}.`, tone: "ok" });
      await mutate();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Failed to delete invoice.", tone: "err" });
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editingProfile) return;
    const fd = new FormData(e.currentTarget);
    const parseLines = (v: FormDataEntryValue | null) =>
      String(v || "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

    const payload: Record<string, unknown> = {
      ...(isNewProfile ? {} : { id: editingProfile.id }),
      full_name: String(fd.get("full_name") || "").trim(),
      role_label: String(fd.get("role_label") || "").trim(),
      date_of_joining: String(fd.get("date_of_joining") || "").trim() || null,
      monthly_billing_inr: Number(fd.get("monthly_billing_inr") || 0),
      hsn_sac: String(fd.get("hsn_sac") || "998512").trim(),
      gst_rate_percent: Number(fd.get("gst_rate_percent") ?? 18),
      seller: {
        name: String(fd.get("seller_name") || "").trim(),
        addressLines: parseLines(fd.get("seller_address")),
        gstin: String(fd.get("seller_gstin") || "").trim(),
        stateName: String(fd.get("seller_state_name") || "").trim(),
        stateCode: String(fd.get("seller_state_code") || "").trim(),
      },
      consignee: {
        name: String(fd.get("consignee_name") || "").trim(),
        addressLines: parseLines(fd.get("consignee_address")),
        gstin: String(fd.get("consignee_gstin") || "").trim(),
        stateName: String(fd.get("consignee_state_name") || "").trim(),
        stateCode: String(fd.get("consignee_state_code") || "").trim(),
      },
      buyer: {
        name: String(fd.get("buyer_name") || "").trim(),
        addressLines: parseLines(fd.get("buyer_address")),
        gstin: String(fd.get("buyer_gstin") || "").trim(),
        stateName: String(fd.get("buyer_state_name") || "").trim(),
        stateCode: String(fd.get("buyer_state_code") || "").trim(),
      },
      bank_name: String(fd.get("bank_name") || "").trim() || null,
      account_holder_name: String(fd.get("account_holder_name") || "").trim() || null,
      ifsc_code: String(fd.get("ifsc_code") || "").trim().toUpperCase() || null,
      branch_name: String(fd.get("branch_name") || "").trim() || null,
    };
    const acct = String(fd.get("account_number") || "").trim();
    const pan = String(fd.get("pan") || "").trim();
    const uan = String(fd.get("uan_number") || "").trim();
    if (isNewProfile || acct) payload.account_number = acct || null;
    if (isNewProfile || pan) payload.pan = pan.toUpperCase() || null;
    if (isNewProfile || uan) payload.uan_number = uan || null;

    setProfileBusy(true);
    setMsg(null);
    try {
      await apiFetchJson("/api/hrms/invoices/profiles", {
        method: isNewProfile ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setEditingProfile(null);
      setMsg({ text: isNewProfile ? "Invoice profile created." : "Invoice profile updated.", tone: "ok" });
      await mutate();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Failed to save profile.", tone: "err" });
    } finally {
      setProfileBusy(false);
    }
  }

  if (meSwr.isLoading || !meSwr.data) {
    return <p className="p-6 text-sm text-[var(--ats-text-muted)]">Checking access…</p>;
  }
  if (!isAdmin) {
    return (
      <ModulePageFrame title="Client Invoices" subtitle="Admin-only billing module">
        <div className={UI.card + " p-6"}>
          <p className="text-sm font-medium text-rose-700">This module is restricted to Administrators only.</p>
          <Link href="/hrms" className={UI.secondaryButton + " mt-4 inline-block py-1.5 text-xs"}>
            ← Back to HRMS
          </Link>
        </div>
      </ModulePageFrame>
    );
  }

  return (
    <ModulePageFrame
      title="Client Invoices"
      subtitle="Admin-only monthly B2B Tax Invoices matching Aasthix Talent's Tally format (18% IGST)."
      metrics={
        <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
          <ShieldCheck className="h-3.5 w-3.5 text-teal-700" />
          Admin only · {invoices.length} invoice{invoices.length === 1 ? "" : "s"}
        </span>
      }
      actions={
        <Link href="/hrms" className={UI.secondaryButton + " py-1.5 text-xs"}>
          ← HRMS Home
        </Link>
      }
    >
      <div className="space-y-5">
        {msg ? (
          <div
            role="status"
            className={`rounded-xl border px-3.5 py-2.5 text-sm ${
              msg.tone === "ok"
                ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                : "border-rose-300 bg-rose-50 text-rose-900"
            }`}
          >
            {msg.text}
          </div>
        ) : null}

        {data?.migration_required ? (
          <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            Database tables are pending. Run migration <code>0131_hrms_client_invoices.sql</code> (automatic on Railway deploy).
          </div>
        ) : null}

        {/* Generator Form */}
        <form onSubmit={handleGenerate} className={UI.card + " p-5 space-y-4"}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ats-text)]">Generate monthly Tax Invoice</h2>
              <p className="text-xs text-[var(--ats-text-muted)]">
                Formula: Daily rate = Monthly billing ÷ calendar days · Taxable = Daily rate × (Days − Absent) · +18% IGST extra.
              </p>
            </div>
            <FileSpreadsheet className="h-5 w-5 text-teal-700" />
          </div>

          <div className="grid gap-3 md:grid-cols-6">
            <label className="md:col-span-2 text-xs font-medium text-[var(--ats-text-muted)]">
              Name
              <select
                className={UI.select + " mt-1 text-sm"}
                value={profileId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setProfileId(nextId);
                  const prof = profiles.find((p) => String(p.id) === nextId);
                  setAbsentDays(String(preDojAbsentSuggestion(prof?.date_of_joining, year, month)));
                }}
                required
              >
                {profiles.length === 0 ? <option value="">No profiles</option> : null}
                {profiles.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.full_name} ({inr(p.monthly_billing_inr)}/mo)
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs font-medium text-[var(--ats-text-muted)]">
              Month
              <select
                className={UI.select + " mt-1 text-sm"}
                value={month}
                onChange={(e) => onSelectPeriod(Number(e.target.value), year)}
              >
                {MONTHS.map((mName, idx) => (
                  <option key={mName} value={idx + 1}>{mName}</option>
                ))}
              </select>
            </label>

            <label className="text-xs font-medium text-[var(--ats-text-muted)]">
              Year
              <select
                className={UI.select + " mt-1 text-sm"}
                value={year}
                onChange={(e) => onSelectPeriod(month, Number(e.target.value))}
              >
                {[2025, 2026, 2027, 2028, 2029, 2030].map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </label>

            <label className="text-xs font-medium text-[var(--ats-text-muted)]">
              Absent Days
              <input
                type="number"
                min={0}
                max={getDaysInMonth(year, month)}
                step="0.5"
                value={absentDays}
                onChange={(e) => setAbsentDays(e.target.value)}
                className={UI.input + " mt-1 text-sm"}
                required
              />
            </label>

            <label className="text-xs font-medium text-[var(--ats-text-muted)]">
              Invoice No.
              <input
                type="text"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                placeholder="B2B/07"
                className={UI.input + " mt-1 text-sm"}
              />
            </label>
          </div>

          <div className="grid gap-3 md:grid-cols-6">
            <label className="text-xs font-medium text-[var(--ats-text-muted)]">
              Invoice Date
              <DatePicker
                value={invoiceDate}
                onChange={setInvoiceDate}
                className="mt-1"
                required
              />
            </label>
            <label className="md:col-span-5 text-xs font-medium text-[var(--ats-text-muted)]">
              Description Override (optional)
              <input
                type="text"
                value={descriptionOverride}
                onChange={(e) => setDescriptionOverride(e.target.value)}
                placeholder={
                  selectedProfile
                    ? `Recruitment Services fee of ${selectedProfile.full_name} for ${selectedProfile.role_label}`
                    : "Recruitment Services fee…"
                }
                className={UI.input + " mt-1 text-sm"}
              />
            </label>
          </div>

          {previewCalc && selectedProfile ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4">
              <div className="grid gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <div className="text-[var(--ats-text-muted)]">Days in {MONTH_SHORT[month - 1]}</div>
                  <div className="mt-0.5 text-sm font-semibold">{previewCalc.days}</div>
                </div>
                <div>
                  <div className="text-[var(--ats-text-muted)]">Worked Days</div>
                  <div className="mt-0.5 text-sm font-semibold">{previewCalc.worked}</div>
                </div>
                <div>
                  <div className="text-[var(--ats-text-muted)]">Daily Rate</div>
                  <div className="mt-0.5 text-sm font-semibold">{inr(previewCalc.dailyRate)}</div>
                </div>
                <div>
                  <div className="text-[var(--ats-text-muted)]">Taxable Amount</div>
                  <div className="mt-0.5 text-sm font-semibold">{inr(previewCalc.taxable)}</div>
                </div>
                <div>
                  <div className="text-[var(--ats-text-muted)]">IGST ({selectedProfile.gst_rate_percent}%)</div>
                  <div className="mt-0.5 text-sm font-semibold">{inr(previewCalc.igst)}</div>
                </div>
                <div>
                  <div className="text-[var(--ats-text-muted)]">Invoice Total</div>
                  <div className="mt-0.5 text-base font-bold text-teal-800">{inr(previewCalc.total)}</div>
                </div>
              </div>
              {previewCalc.preDojHint > 0 ? (
                <p className="mt-2 text-[11px] text-amber-800">
                  DOJ is {selectedProfile.date_of_joining} — {previewCalc.preDojHint} pre-joining day(s) auto-suggested in Absent Days. Adjust if needed.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[var(--ats-text-muted)]">
              Personal employee bank/PAN/UAN details are never printed on the client invoice PDF.
            </p>
            <button type="submit" disabled={busy || !selectedProfile} className={UI.primaryButton + " py-2 text-sm"}>
              {busy ? "Generating PDF…" : "Generate Invoice"}
            </button>
          </div>
        </form>

        {/* Generated Invoices Table */}
        <section className={UI.card + " overflow-x-auto"}>
          <div className="border-b border-[var(--ats-border)] px-4 py-3">
            <h2 className="text-sm font-semibold text-[var(--ats-text)]">Generated Invoices</h2>
          </div>
          {error ? (
            <div className="p-6 text-sm text-rose-600">Failed to load invoices.</div>
          ) : isLoading ? (
            <div className="p-6 text-sm text-slate-500">Loading invoices…</div>
          ) : (
            <table className="w-full min-w-[880px] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Invoice No.</th>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Period</th>
                  <th className="px-4 py-2.5 text-right">Worked / Days</th>
                  <th className="px-4 py-2.5 text-right">Taxable</th>
                  <th className="px-4 py-2.5 text-right">IGST 18%</th>
                  <th className="px-4 py-2.5 text-right">Total</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id} className="border-t border-[var(--ats-border)]">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold">{inv.invoice_number}</td>
                    <td className="px-4 py-2.5 text-xs">{inv.invoice_date}</td>
                    <td className="px-4 py-2.5 text-xs font-medium">{inv.employee_name}</td>
                    <td className="px-4 py-2.5 text-xs">{MONTH_SHORT[inv.billing_month - 1]} {inv.billing_year}</td>
                    <td className="px-4 py-2.5 text-right text-xs">{inv.worked_days} / {inv.days_in_month} ({inv.absent_days} abs)</td>
                    <td className="px-4 py-2.5 text-right text-xs">{inr(inv.taxable_amount_inr)}</td>
                    <td className="px-4 py-2.5 text-right text-xs">{inr(inv.igst_amount_inr)}</td>
                    <td className="px-4 py-2.5 text-right text-xs font-semibold">{inr(inv.total_amount_inr)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <a
                          href={`/api/hrms/invoices/${inv.id}/download?inline=1`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-slate-600 hover:text-teal-700"
                          title="Preview PDF"
                        >
                          <Eye className="h-4 w-4" />
                        </a>
                        <a
                          href={`/api/hrms/invoices/${inv.id}/download`}
                          className="text-teal-700 hover:text-teal-900"
                          title="Download PDF"
                        >
                          <Download className="h-4 w-4" />
                        </a>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(inv)}
                          className="text-slate-400 hover:text-rose-600"
                          title="Delete invoice"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {invoices.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-sm text-[var(--ats-text-muted)]">
                      No invoices generated yet. Select a name, month, and absent days above to generate your first PDF.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          )}
        </section>

        {/* Billing Profiles (Admin-Only) */}
        <section className={UI.card + " p-5 space-y-4"}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--ats-text)]">Billing Profiles &amp; Admin-Only Bank Reference</h2>
              <p className="text-xs text-[var(--ats-text-muted)]">
                Store monthly client billing rates, client GST details, and private employee bank/PAN/UAN references.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className={UI.secondaryButton + " py-1.5 text-xs"}
                onClick={() => setRevealBank((prev) => !prev)}
              >
                {revealBank ? "Hide Bank/PAN" : "Reveal Bank/PAN"}
              </button>
              <button
                type="button"
                className={UI.secondaryButton + " inline-flex items-center gap-1 py-1.5 text-xs"}
                onClick={() => {
                  const base = profiles[0];
                  setIsNewProfile(true);
                  setEditingProfile({
                    full_name: "",
                    role_label: "Data Engineer (Azure & Databricks)",
                    date_of_joining: null,
                    monthly_billing_inr: 0,
                    hsn_sac: "998512",
                    gst_rate_percent: 18,
                    seller: base?.seller,
                    consignee: base?.consignee,
                    buyer: base?.buyer,
                  });
                }}
              >
                <Plus className="h-3.5 w-3.5" /> Add Profile
              </button>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            {profiles.map((p) => (
              <div key={p.id} className={UI.sectionCard + " p-4 space-y-1.5 text-xs"}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-[var(--ats-text)]">{p.full_name}</div>
                    <div className="text-[var(--ats-text-muted)]">{p.role_label}</div>
                  </div>
                  <button
                    type="button"
                    className="rounded p-1 text-slate-500 hover:bg-slate-200/60 hover:text-teal-700"
                    title={`Edit ${p.full_name}`}
                    onClick={() => {
                      setIsNewProfile(false);
                      setEditingProfile(p);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div>Billing / mo: <strong>{inr(p.monthly_billing_inr)}</strong> + {p.gst_rate_percent}% IGST</div>
                <div>DOJ: <strong>{p.date_of_joining || "—"}</strong> · HSN: <strong>{p.hsn_sac}</strong></div>
                <div className="text-[var(--ats-text-muted)]">Bill to: {p.buyer.name} ({p.buyer.gstin})</div>
                <div className="pt-1 border-t border-[var(--ats-border)] text-[var(--ats-text-muted)]">
                  Bank: {p.bank_name || "Not added"}{p.ifsc_code ? ` · ${p.ifsc_code}` : ""}
                  <br />
                  Acct: {revealBank ? (p.account_number || "—") : (p.account_number_masked || "—")} · PAN: {revealBank ? (p.pan || "—") : (p.pan_masked || "—")}
                  <br />
                  UAN: {revealBank ? (p.uan_number || "—") : (p.uan_masked || "—")}
                </div>
              </div>
            ))}
          </div>

          {editingProfile ? (
            <form onSubmit={saveProfile} className="rounded-xl border border-teal-300 bg-teal-50/40 p-4 space-y-3" autoComplete="off">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">{isNewProfile ? "Add Billing Profile" : `Edit Profile — ${editingProfile.full_name}`}</h3>
                <button type="button" className="text-xs text-slate-600 underline" onClick={() => setEditingProfile(null)}>Cancel</button>
              </div>
              <div className="grid gap-3 md:grid-cols-3 text-xs">
                <label>Name<input className={UI.input + " mt-1 text-xs"} name="full_name" defaultValue={editingProfile.full_name || ""} required /></label>
                <label>Role Label (on PDF)<input className={UI.input + " mt-1 text-xs"} name="role_label" defaultValue={editingProfile.role_label || ""} required /></label>
                <label>Monthly Billing (INR)<input className={UI.input + " mt-1 text-xs"} name="monthly_billing_inr" type="number" step="0.01" min="1" defaultValue={editingProfile.monthly_billing_inr || ""} required /></label>
                <label>DOJ<DatePicker key={editingProfile.id} name="date_of_joining" defaultValue={editingProfile.date_of_joining || ""} className="mt-1" /></label>
                <label>HSN/SAC<input className={UI.input + " mt-1 text-xs"} name="hsn_sac" defaultValue={editingProfile.hsn_sac || "998512"} required /></label>
                <label>IGST %<input className={UI.input + " mt-1 text-xs"} name="gst_rate_percent" type="number" step="0.01" min="0" max="28" defaultValue={editingProfile.gst_rate_percent ?? 18} required /></label>
              </div>

              <div className="grid gap-3 md:grid-cols-3 text-xs">
                <div className="space-y-1.5 rounded-lg border border-[var(--ats-border)] bg-white p-2.5">
                  <div className="font-semibold">Seller (From)</div>
                  <input className={UI.input + " text-xs"} name="seller_name" defaultValue={editingProfile.seller?.name || ""} placeholder="Company Name" required />
                  <textarea className={UI.input + " text-xs"} name="seller_address" rows={3} defaultValue={(editingProfile.seller?.addressLines || []).join("\n")} placeholder="Address lines" required />
                  <input className={UI.input + " text-xs"} name="seller_gstin" defaultValue={editingProfile.seller?.gstin || ""} placeholder="GSTIN" />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input className={UI.input + " text-xs"} name="seller_state_name" defaultValue={editingProfile.seller?.stateName || ""} placeholder="State" />
                    <input className={UI.input + " text-xs"} name="seller_state_code" defaultValue={editingProfile.seller?.stateCode || ""} placeholder="Code" />
                  </div>
                </div>
                <div className="space-y-1.5 rounded-lg border border-[var(--ats-border)] bg-white p-2.5">
                  <div className="font-semibold">Consignee (Ship to)</div>
                  <input className={UI.input + " text-xs"} name="consignee_name" defaultValue={editingProfile.consignee?.name || ""} placeholder="Company Name" required />
                  <textarea className={UI.input + " text-xs"} name="consignee_address" rows={3} defaultValue={(editingProfile.consignee?.addressLines || []).join("\n")} placeholder="Address lines" required />
                  <input className={UI.input + " text-xs"} name="consignee_gstin" defaultValue={editingProfile.consignee?.gstin || ""} placeholder="GSTIN" />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input className={UI.input + " text-xs"} name="consignee_state_name" defaultValue={editingProfile.consignee?.stateName || ""} placeholder="State" />
                    <input className={UI.input + " text-xs"} name="consignee_state_code" defaultValue={editingProfile.consignee?.stateCode || ""} placeholder="Code" />
                  </div>
                </div>
                <div className="space-y-1.5 rounded-lg border border-[var(--ats-border)] bg-white p-2.5">
                  <div className="font-semibold">Buyer (Bill to)</div>
                  <input className={UI.input + " text-xs"} name="buyer_name" defaultValue={editingProfile.buyer?.name || ""} placeholder="Company Name" required />
                  <textarea className={UI.input + " text-xs"} name="buyer_address" rows={3} defaultValue={(editingProfile.buyer?.addressLines || []).join("\n")} placeholder="Address lines" required />
                  <input className={UI.input + " text-xs"} name="buyer_gstin" defaultValue={editingProfile.buyer?.gstin || ""} placeholder="GSTIN" />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input className={UI.input + " text-xs"} name="buyer_state_name" defaultValue={editingProfile.buyer?.stateName || ""} placeholder="State" />
                    <input className={UI.input + " text-xs"} name="buyer_state_code" defaultValue={editingProfile.buyer?.stateCode || ""} placeholder="Code" />
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-amber-200 bg-white p-3">
                <div className="mb-2 text-xs font-semibold text-amber-900">Admin-Only Employee Bank / PAN / UAN (NOT printed on Client Invoice PDF)</div>
                <div className="grid gap-2 md:grid-cols-4 text-xs">
                  <input className={UI.input + " text-xs"} name="bank_name" defaultValue={editingProfile.bank_name || ""} placeholder="Bank Name" />
                  <input className={UI.input + " text-xs"} name="account_holder_name" defaultValue={editingProfile.account_holder_name || ""} placeholder="Account Holder Name" />
                  <input className={UI.input + " text-xs"} name="account_number" placeholder={editingProfile.account_number_masked ? `Saved (${editingProfile.account_number_masked})` : "Account Number"} />
                  <input className={UI.input + " text-xs"} name="ifsc_code" defaultValue={editingProfile.ifsc_code || ""} placeholder="IFSC Code" />
                  <input className={UI.input + " text-xs"} name="branch_name" defaultValue={editingProfile.branch_name || ""} placeholder="Branch Name" />
                  <input className={UI.input + " text-xs"} name="pan" placeholder={editingProfile.pan_masked ? `Saved (${editingProfile.pan_masked})` : "PAN"} />
                  <input className={UI.input + " text-xs"} name="uan_number" placeholder={editingProfile.uan_masked ? `Saved (${editingProfile.uan_masked})` : "UAN No."} />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button type="button" className={UI.secondaryButton + " py-1.5 text-xs"} onClick={() => setEditingProfile(null)}>Cancel</button>
                <button type="submit" disabled={profileBusy} className={UI.primaryButton + " py-1.5 text-xs"}>
                  {profileBusy ? "Saving…" : "Save Profile"}
                </button>
              </div>
            </form>
          ) : null}
        </section>
      </div>
    </ModulePageFrame>
  );
}
