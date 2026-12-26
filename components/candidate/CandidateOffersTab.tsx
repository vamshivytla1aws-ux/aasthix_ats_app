"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileSignature,
  Plus,
  Send,
  Trash2,
  XCircle,
  AlertCircle,
  Ban,
} from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { formatDateTimeIST, formatINR } from "@/components/candidate/profileTypes";
import { buildDefaultBreakupForCtc, computeOfferBreakupTotals, formatIndianWhole, type OfferCtcBreakup } from "@/lib/offers/ctcBreakup";

type ApprovalStep = {
  id: number;
  step_order: number;
  step_label: string;
  approver_role: string | null;
  approver_user_id: number | null;
  approver_name?: string | null;
  status: "waiting" | "pending" | "approved" | "rejected" | "skipped";
  comment?: string | null;
  decided_at?: string | null;
};

type OfferItem = {
  id: number;
  offer_ref: string;
  version: number;
  application_id: number;
  designation: string;
  company_name: string;
  work_location: string | null;
  employment_type: string;
  currency: string;
  ctc_annual: string | number;
  fixed_pay: string | number | null;
  variable_pay: string | number | null;
  joining_bonus: string | number | null;
  joining_date: string | null;
  expiry_date: string | null;
  status: string;
  esign_provider: "built_in" | "zoho_sign" | "docusign";
  esign_signing_url: string | null;
  signed_by_name: string | null;
  signed_at: string | null;
  declined_reason: string | null;
  rendered_subject: string | null;
  rendered_body: string | null;
  created_at: string;
  approval_steps: ApprovalStep[];
};

type OfferTemplate = {
  id: number;
  name: string;
  employment_type: string;
  default_expiry_days: number;
};

const STATUS_BADGE: Record<string, string> = {
  draft: "border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200",
  pending_approval: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  approved: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  rejected: "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
  sent: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
  viewed: "border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300",
  signed: "border-teal-400 bg-teal-50 text-teal-800 dark:border-teal-600 dark:bg-teal-950/40 dark:text-teal-300",
  declined: "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
  expired: "border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300",
  withdrawn: "border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300",
};

const EMPTY_FORM = {
  template_id: "",
  designation: "",
  department: "Engineering & Product Development",
  company_name: "AASTHIX TALENT",
  candidate_address: "",
  work_location: "Bangalore",
  employment_type: "Contract To Hire",
  currency: "INR",
  ctc_annual: "",
  fixed_pay: "",
  variable_pay: "",
  joining_bonus: "",
  joining_date: "",
  expiry_date: "",
  probation_months: "6",
  notice_period_days: "30",
  esign_provider: "built_in" as "built_in" | "zoho_sign" | "docusign",
};

export default function CandidateOffersTab({
  candidateId,
  applicationId,
  jobTitle,
  canManage,
}: {
  candidateId: number;
  applicationId: number | null;
  jobTitle: string | null;
  canManage: boolean;
}) {
  const [offers, setOffers] = useState<OfferItem[]>([]);
  const [templates, setTemplates] = useState<OfferTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [approvalComment, setApprovalComment] = useState("");
  const [sendWhatsapp, setSendWhatsapp] = useState(false);
  const [lastSigningUrl, setLastSigningUrl] = useState<Record<number, string>>({});
  const [confirmWithdrawId, setConfirmWithdrawId] = useState<number | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [form, setForm] = useState({ ...EMPTY_FORM, designation: jobTitle || "" });
  const [breakup, setBreakup] = useState<OfferCtcBreakup>(() => buildDefaultBreakupForCtc(1800000));
  const [showBreakup, setShowBreakup] = useState(false);

  const computedBreakup = computeOfferBreakupTotals(breakup, form.ctc_annual || 0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [offerRes, tplRes] = await Promise.all([
        apiFetchJson<{ offers: OfferItem[] }>(`/api/offers?candidate_id=${candidateId}`),
        apiFetchJson<{ templates: OfferTemplate[] }>("/api/offer-templates").catch(() => ({ templates: [] })),
      ]);
      setOffers(Array.isArray(offerRes.offers) ? offerRes.offers : []);
      setTemplates(Array.isArray(tplRes.templates) ? tplRes.templates : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load offers.");
    } finally {
      setLoading(false);
    }
  }, [candidateId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!applicationId) {
      setError("Link this candidate to a job application before creating an offer.");
      return;
    }
    const ctc = Number(form.ctc_annual);
    if (!Number.isFinite(ctc) || ctc <= 0) {
      setError("Enter a valid annual CTC amount.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetchJson("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          application_id: applicationId,
          template_id: form.template_id ? Number(form.template_id) : undefined,
          designation: form.designation.trim() || jobTitle || "Role",
          department: form.department.trim() || undefined,
          company_name: form.company_name.trim() || "AASTHIX TALENT",
          candidate_address: form.candidate_address.trim() || form.work_location.trim() || undefined,
          work_location: form.work_location.trim() || undefined,
          employment_type: form.employment_type,
          currency: form.currency,
          ctc_annual: ctc,
          ctc_breakup: breakup,
          fixed_pay: form.fixed_pay ? Number(form.fixed_pay) : undefined,
          variable_pay: form.variable_pay ? Number(form.variable_pay) : undefined,
          joining_bonus: form.joining_bonus ? Number(form.joining_bonus) : undefined,
          joining_date: form.joining_date || undefined,
          expiry_date: form.expiry_date || undefined,
          probation_months: Number(form.probation_months || 6),
          notice_period_days: Number(form.notice_period_days || 30),
          esign_provider: form.esign_provider,
        }),
      });
      setShowCreate(false);
      setForm({ ...EMPTY_FORM, designation: jobTitle || "" });
      setNotice("Draft offer created.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create offer.");
    } finally {
      setSaving(false);
    }
  }

  async function runAction(offerId: number, fn: () => Promise<void>) {
    setBusyId(offerId);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Offer Letters & E-Signature</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Create versioned offers, route through approval steps, and collect verified e-signatures.
          </p>
        </div>
        {canManage && applicationId ? (
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#115e59]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {showCreate ? "Cancel" : "New Offer Draft"}
          </button>
        ) : null}
      </div>

      {error ? (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="flex items-center gap-2 rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-800 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
          {notice}
        </div>
      ) : null}

      {showCreate ? (
        <form onSubmit={handleCreate} className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-800/40">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Template
              <select
                value={form.template_id}
                onChange={(e) => setForm((f) => ({ ...f, template_id: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="">Default active template</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Designation
              <input
                required
                value={form.designation}
                onChange={(e) => setForm((f) => ({ ...f, designation: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Annual CTC ({form.currency})
              <input
                required
                type="number"
                min="0"
                step="1000"
                placeholder="1800000"
                value={form.ctc_annual}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((f) => ({ ...f, ctc_annual: val }));
                  const num = Number(val);
                  if (Number.isFinite(num) && num > 0) setBreakup(buildDefaultBreakupForCtc(num));
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Department
              <input
                value={form.department}
                onChange={(e) => setForm((f) => ({ ...f, department: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Candidate Address (Page 1 &ldquo;To,&rdquo;)
              <input
                placeholder="Bangalore, Karnataka"
                value={form.candidate_address}
                onChange={(e) => setForm((f) => ({ ...f, candidate_address: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Employment Type
              <select
                value={form.employment_type}
                onChange={(e) => setForm((f) => ({ ...f, employment_type: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="Contract To Hire">Contract To Hire</option>
                <option value="Full Time">Full Time</option>
                <option value="Contract">Contract</option>
                <option value="Internship">Internship</option>
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Probation (Months)
              <input
                type="number"
                min="0"
                max="24"
                value={form.probation_months}
                onChange={(e) => setForm((f) => ({ ...f, probation_months: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Notice Period (Days)
              <input
                type="number"
                min="0"
                max="180"
                value={form.notice_period_days}
                onChange={(e) => setForm((f) => ({ ...f, notice_period_days: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Joining Date
              <input
                type="date"
                value={form.joining_date}
                onChange={(e) => setForm((f) => ({ ...f, joining_date: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Offer Expiry Date
              <input
                type="date"
                value={form.expiry_date}
                onChange={(e) => setForm((f) => ({ ...f, expiry_date: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Work Location
              <input
                value={form.work_location}
                onChange={(e) => setForm((f) => ({ ...f, work_location: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              E-Signature Provider
              <select
                value={form.esign_provider}
                onChange={(e) => setForm((f) => ({ ...f, esign_provider: e.target.value as typeof f.esign_provider }))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="built_in">Built-in E-Sign (Secure Link)</option>
                <option value="zoho_sign">Zoho Sign</option>
                <option value="docusign">DocuSign</option>
              </select>
            </label>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setShowBreakup((v) => !v)}
              className="flex w-full items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200"
            >
              <span>Page 4 CTC Breakup ({computedBreakup.lpaLabel} · Net Monthly ₹{formatIndianWhole(computedBreakup.netMonthly)})</span>
              <span className="text-[#0f766e] dark:text-teal-400">{showBreakup ? "Hide rows" : "Edit rows"}</span>
            </button>
            {showBreakup ? (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {([
                  ["basic", "Basic Salary (Annual)"],
                  ["hra", "HRA (Annual)"],
                  ["special", "Special Allowance (Annual)"],
                  ["conveyance", "Conveyance Allowance (Annual)"],
                  ["employerPf", "Employer PF Income (Annual)"],
                  ["other", "Other Allowance (Annual)"],
                  ["professionalTax", "Professional Tax (Annual)"],
                  ["employerPfDeduction", "Employer PF Deduction (Annual)"],
                  ["employeePf", "Employee PF (Annual)"],
                  ["tds", "TDS (Annual)"],
                ] as const).map(([key, label]) => (
                  <label key={key} className="text-[11px] text-slate-600 dark:text-slate-400">
                    {label}
                    <input
                      type="number"
                      min="0"
                      value={breakup[key]}
                      onChange={(e) => setBreakup((prev) => ({ ...prev, [key]: Math.max(0, Number(e.target.value) || 0) }))}
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </label>
                ))}
                <div className="sm:col-span-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  <strong>Income Total:</strong> ₹{formatIndianWhole(computedBreakup.totalAnnualIncome)} / yr (₹{formatIndianWhole(computedBreakup.totalMonthlyIncome)} / mo) ·{" "}
                  <strong>Deductions:</strong> ₹{formatIndianWhole(computedBreakup.totalAnnualDeductions)} / yr ·{" "}
                  <strong>Net:</strong> ₹{formatIndianWhole(computedBreakup.netMonthly)} / mo ({computedBreakup.netSalaryInWords})
                </div>
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#115e59] disabled:opacity-60"
            >
              <FileSignature className="h-3.5 w-3.5" aria-hidden />
              {saving ? "Creating..." : "Create Draft"}
            </button>
          </div>
        </form>
      ) : null}

      {loading ? (
        <div className="space-y-2">
          <div className="h-24 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
        </div>
      ) : offers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/30 dark:text-slate-400">
          No offers created yet for this candidate.
          {!applicationId ? " Link this candidate to a job first." : ""}
        </div>
      ) : (
        <ul className="space-y-4">
          {offers.map((offer) => {
            const busy = busyId === offer.id;
            const signingUrl = lastSigningUrl[offer.id] || offer.esign_signing_url;
            return (
              <li key={offer.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900/60">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {offer.offer_ref} · v{offer.version} — {offer.designation}
                      </span>
                      <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize ${STATUS_BADGE[offer.status] || STATUS_BADGE.draft}`}>
                        {offer.status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      CTC: <strong className="text-slate-800 dark:text-slate-200">{formatINR(offer.ctc_annual)}</strong> · {offer.employment_type} · {offer.work_location || "India"} · Provider: {offer.esign_provider.replace("_", " ")}
                    </p>
                  </div>
                  <a
                    href={`/api/offers/${offer.id}/pdf`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                    {offer.status === "signed" ? "Signed 4-Page PDF" : "4-Page PDF"}
                  </a>
                </div>

                {/* Approval Chain Stepper */}
                {offer.approval_steps.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {offer.approval_steps.map((s) => (
                      <div
                        key={s.id}
                        className={[
                          "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium",
                          s.status === "approved"
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300"
                            : s.status === "rejected"
                              ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-300"
                              : s.status === "pending"
                                ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
                                : "border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400",
                        ].join(" ")}
                      >
                        {s.status === "approved" ? (
                          <CheckCircle2 className="h-3 w-3" aria-hidden />
                        ) : s.status === "rejected" ? (
                          <XCircle className="h-3 w-3" aria-hidden />
                        ) : (
                          <Clock className="h-3 w-3" aria-hidden />
                        )}
                        {s.step_order}. {s.step_label}
                      </div>
                    ))}
                  </div>
                ) : null}

                {offer.status === "signed" && offer.signed_by_name ? (
                  <div className="mt-3 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-2 text-xs text-teal-900 dark:border-teal-800 dark:bg-teal-950/30 dark:text-teal-200">
                    Signed by <strong>{offer.signed_by_name}</strong> on {formatDateTimeIST(offer.signed_at)} IST
                  </div>
                ) : null}

                {signingUrl ? (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs text-sky-900 dark:border-sky-800 dark:bg-sky-950/30 dark:text-sky-200">
                    <span className="truncate font-mono text-[11px]">{signingUrl}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(signingUrl);
                        setNotice("Signing link copied to clipboard.");
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-300 bg-white px-2 py-1 text-[11px] font-semibold text-sky-800 dark:border-sky-700 dark:bg-slate-900 dark:text-sky-200"
                    >
                      <Copy className="h-3 w-3" aria-hidden />
                      Copy link
                    </button>
                  </div>
                ) : null}

                {/* Inline Action Bar */}
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                  {canManage && ["draft", "rejected"].includes(offer.status) ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(offer.id, async () => {
                          await apiFetchJson(`/api/offers/${offer.id}/submit`, { method: "POST" });
                          setNotice("Offer submitted for approval.");
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden />
                      Submit for approval
                    </button>
                  ) : null}

                  {offer.status === "pending_approval" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        placeholder="Optional comment..."
                        value={approvalComment}
                        onChange={(e) => setApprovalComment(e.target.value)}
                        className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(offer.id, async () => {
                            await apiFetchJson(`/api/offers/${offer.id}/approve`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ decision: "approve", comment: approvalComment }),
                            });
                            setApprovalComment("");
                            setNotice("Approval step recorded.");
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                        Approve step
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(offer.id, async () => {
                            await apiFetchJson(`/api/offers/${offer.id}/approve`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ decision: "reject", comment: approvalComment }),
                            });
                            setApprovalComment("");
                            setNotice("Offer rejected and returned to draft.");
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-700 dark:bg-slate-900 dark:text-rose-300"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden />
                        Reject
                      </button>
                    </div>
                  ) : null}

                  {canManage && offer.status === "approved" ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={sendWhatsapp}
                          onChange={(e) => setSendWhatsapp(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        Also notify on WhatsApp
                      </label>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(offer.id, async () => {
                            const res = await apiFetchJson<{ signing_url?: string | null; email_sent?: boolean }>(
                              `/api/offers/${offer.id}/send`,
                              {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  provider: offer.esign_provider,
                                  send_email: true,
                                  send_whatsapp: sendWhatsapp,
                                }),
                              }
                            );
                            if (res.signing_url) {
                              setLastSigningUrl((prev) => ({ ...prev, [offer.id]: res.signing_url! }));
                            }
                            setNotice(res.email_sent ? "Offer sent and emailed with PDF." : "Offer sent — copy the signing link above.");
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#115e59] disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" aria-hidden />
                        Send Offer ({offer.esign_provider.replace("_", " ")})
                      </button>
                    </div>
                  ) : null}

                  {canManage && offer.status === "draft" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(offer.id, async () => {
                          await apiFetchJson(`/api/offers/${offer.id}`, { method: "DELETE" });
                          setNotice("Draft deleted.");
                        })
                      }
                      className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      Delete draft
                    </button>
                  ) : null}

                  {canManage && !["draft", "signed", "declined", "expired", "withdrawn"].includes(offer.status) ? (
                    confirmWithdrawId === offer.id ? (
                      <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        <input
                          placeholder="Reason (optional)"
                          value={withdrawReason}
                          onChange={(e) => setWithdrawReason(e.target.value)}
                          className="h-7 rounded border border-slate-300 px-2 text-xs dark:border-slate-600 dark:bg-slate-900"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(offer.id, async () => {
                              await apiFetchJson(`/api/offers/${offer.id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ action: "withdraw", reason: withdrawReason }),
                              });
                              setConfirmWithdrawId(null);
                              setWithdrawReason("");
                              setNotice("Offer withdrawn.");
                            })
                          }
                          className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          Confirm withdraw
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmWithdrawId(null)}
                          className="rounded border border-slate-300 px-2 py-1 text-[11px]"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmWithdrawId(offer.id)}
                        className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                      >
                        <Ban className="h-3.5 w-3.5" aria-hidden />
                        Withdraw
                      </button>
                    )
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
