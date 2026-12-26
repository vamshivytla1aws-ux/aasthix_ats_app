"use client";

import React, { useEffect, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { sanitizeHttpUrl } from "@/lib/security";
import { DatePicker } from "@/components/ui/DateTimeFields";
import ViewportPortal from "@/components/ui/ViewportPortal";

export type ClientContact = {
  id?: number;
  name: string;
  email?: string | null;
  phone?: string | null;
  designation?: string | null;
};

type EditableContact = ClientContact & { _key: string };

export type ClientRow = {
  id: number;
  name: string;
  industry?: string | null;
  service_type?: string | null;
  website?: string | null;
  address?: string | null;
  commercials?: string | null;
  invoice_days?: string | null;
  invoice_agreement: boolean;
  agreement_enabled?: boolean;
  status: string;
  remarks?: string | null;
  agreement_start_date?: string | null;
  agreement_end_date?: string | null;
  renewal_notice_days?: number | null;
  agreement_status?: string;
  agreement_days_left?: number | null;
  created_by_user_id?: number | null;
  owner_name?: string | null;
  job_count?: number;
  open_job_count?: number;
  application_count?: number;
  paid_fees_inr?: number;
  pending_fees_inr?: number;
  draft_fees_inr?: number;
  can_edit?: boolean;
  contacts?: ClientContact[];
  created_at?: string;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const FIELD_CLS =
  "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500";
const LABEL_CLS = "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300";
const SECTION_CLS =
  "rounded-xl border border-slate-200 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40";

export default function ClientModal({
  open,
  mode,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  mode: "create" | "edit";
  initial?: ClientRow | null;
  onClose: () => void;
  onSaved: (client: ClientRow) => void;
}) {
  const keySeq = useRef(0);
  const nextKey = () => {
    keySeq.current += 1;
    return `spoc-${keySeq.current}`;
  };

  const [name, setName] = useState("");
  const [industry, setIndustry] = useState("");
  const [serviceType, setServiceType] = useState("");
  const [website, setWebsite] = useState("");
  const [address, setAddress] = useState("");
  const [commercials, setCommercials] = useState("");
  const [invoiceDays, setInvoiceDays] = useState("");
  const [agreementEnabled, setAgreementEnabled] = useState(false);
  const [status, setStatus] = useState<"Active" | "Inactive">("Active");
  const [remarks, setRemarks] = useState("");
  const [agreementStartDate, setAgreementStartDate] = useState("");
  const [agreementEndDate, setAgreementEndDate] = useState("");
  const [renewalNoticeDays, setRenewalNoticeDays] = useState("30");
  const [contacts, setContacts] = useState<EditableContact[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setDirty(false);
    setName(initial?.name ?? "");
    setIndustry(initial?.industry ?? "");
    setServiceType(initial?.service_type ?? "");
    setWebsite(initial?.website ?? "");
    setAddress(initial?.address ?? "");
    setCommercials(initial?.commercials ?? "");
    setInvoiceDays(initial?.invoice_days ?? "");
    setAgreementEnabled(Boolean(initial?.agreement_enabled ?? initial?.invoice_agreement ?? false));
    setStatus(String(initial?.status || "Active").toLowerCase() === "inactive" ? "Inactive" : "Active");
    setRemarks(initial?.remarks ?? "");
    setAgreementStartDate(
      initial?.agreement_start_date ? String(initial.agreement_start_date).slice(0, 10) : ""
    );
    setAgreementEndDate(
      initial?.agreement_end_date ? String(initial.agreement_end_date).slice(0, 10) : ""
    );
    setRenewalNoticeDays(String(initial?.renewal_notice_days ?? 30));
    setContacts(
      Array.isArray(initial?.contacts)
        ? initial!.contacts!.map((c) => ({
            ...c,
            _key: c.id ? `id-${c.id}` : nextKey(),
          }))
        : []
    );
  }, [open, initial]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, submitting]);

  if (!open) return null;

  function markDirty() {
    if (!dirty) setDirty(true);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("Client name is required.");
      return;
    }

    const trimmedWebsite = website.trim();
    if (trimmedWebsite && !sanitizeHttpUrl(trimmedWebsite)) {
      setFormError("Website must start with http:// or https://.");
      return;
    }

    if (invoiceDays.trim() !== "") {
      const n = Number(invoiceDays);
      if (!Number.isInteger(n) || n < 0 || n > 365) {
        setFormError("Invoice days must be a whole number between 0 and 365.");
        return;
      }
    }

    if (agreementEnabled) {
      if (!agreementStartDate || !agreementEndDate) {
        setFormError("Agreement start and end dates are required when agreement is enabled.");
        return;
      }
      if (agreementEndDate < agreementStartDate) {
        setFormError("Agreement end date must be on or after the start date.");
        return;
      }
      const notice = Number(renewalNoticeDays || "30");
      if (!Number.isInteger(notice) || notice < 1 || notice > 365) {
        setFormError("Renewal notice days must be a whole number between 1 and 365.");
        return;
      }
    }

    const cleanContacts: ClientContact[] = [];
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i];
      const nm = String(c.name || "").trim();
      const em = String(c.email || "").trim();
      const ph = String(c.phone || "").trim();
      const dg = String(c.designation || "").trim();
      if (!nm && !em && !ph && !dg) continue;
      if (!nm) {
        setFormError(`SPOC contact #${i + 1} requires a name.`);
        return;
      }
      if (em && !EMAIL_RE.test(em)) {
        setFormError(`SPOC contact "${nm}" has an invalid email address.`);
        return;
      }
      cleanContacts.push({
        ...(c.id ? { id: c.id } : {}),
        name: nm,
        email: em || null,
        phone: ph || null,
        designation: dg || null,
      });
    }

    setSubmitting(true);
    try {
      const payload = {
        name: trimmedName,
        industry: industry.trim() || null,
        service_type: serviceType.trim() || null,
        website: trimmedWebsite || null,
        address: address.trim() || null,
        commercials: commercials.trim() || null,
        invoice_days: invoiceDays.trim() || null,
        invoice_agreement: agreementEnabled,
        agreement_enabled: agreementEnabled,
        status,
        remarks: remarks.trim() || null,
        agreement_start_date: agreementEnabled ? agreementStartDate : null,
        agreement_end_date: agreementEnabled ? agreementEndDate : null,
        renewal_notice_days: agreementEnabled ? Number(renewalNoticeDays || "30") : 30,
        contacts: cleanContacts,
      };
      const saved =
        mode === "create"
          ? await apiFetchJson<ClientRow>("/api/clients", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            })
          : await apiFetchJson<ClientRow>(`/api/clients/${initial?.id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
      setDirty(false);
      onSaved(saved);
      onClose();
    } catch (err: any) {
      setFormError(err?.message || "Failed to save client.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ViewportPortal onClose={() => !submitting && onClose()} dirty={dirty} busy={submitting}>
      <div className="fixed inset-0 z-[var(--ats-layer-dialog,120)] flex items-center justify-center p-3 sm:p-4">
        <button
          type="button"
          aria-label="Close dialog"
          className="absolute inset-0 bg-slate-950/50 backdrop-blur-[1px]"
          onClick={() => !submitting && onClose()}
        />
        <div
          className="relative flex min-h-0 max-h-[min(92vh,calc(100dvh-1rem))] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-labelledby="client-modal-title"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#0d3b38]/20 bg-[#0d3b38] px-5 py-4 text-white">
            <div>
              <h2 id="client-modal-title" className="text-base font-bold">
                {mode === "create" ? "Add Client" : "Edit Client"}
              </h2>
              <p className="text-xs text-teal-100/80">
                Account details, commercial terms, agreement window, and SPOC contacts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => !submitting && onClose()}
              disabled={submitting}
              className="rounded-xl border border-white/20 bg-white/10 p-2 text-white transition hover:bg-white/20 disabled:opacity-50"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-5">
              {formError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                >
                  {formError}
                </div>
              ) : null}

              <div className={SECTION_CLS}>
                <div className="mb-3 text-xs font-bold uppercase tracking-wider text-[#0d3b38] dark:text-teal-300">
                  Basic Info
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="md:col-span-2">
                    <label className={LABEL_CLS}>Client Name *</label>
                    <input
                      className={FIELD_CLS}
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        markDirty();
                      }}
                      placeholder="e.g. Meridian Cloud Systems"
                      required
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLS}>Industry</label>
                    <input
                      className={FIELD_CLS}
                      value={industry}
                      onChange={(e) => {
                        setIndustry(e.target.value);
                        markDirty();
                      }}
                      placeholder="e.g. SaaS, Fintech"
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLS}>Service Type</label>
                    <input
                      className={FIELD_CLS}
                      value={serviceType}
                      onChange={(e) => {
                        setServiceType(e.target.value);
                        markDirty();
                      }}
                      placeholder="e.g. Contract Staffing, Permanent Hiring"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className={LABEL_CLS}>Website</label>
                    <input
                      className={FIELD_CLS}
                      value={website}
                      onChange={(e) => {
                        setWebsite(e.target.value);
                        markDirty();
                      }}
                      placeholder="https://example.com"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className={LABEL_CLS}>Address</label>
                    <textarea
                      className={`${FIELD_CLS} min-h-[80px] resize-y`}
                      value={address}
                      onChange={(e) => {
                        setAddress(e.target.value);
                        markDirty();
                      }}
                      placeholder="Office address"
                    />
                  </div>
                </div>
              </div>

              <div className={SECTION_CLS}>
                <div className="mb-3 text-xs font-bold uppercase tracking-wider text-[#0d3b38] dark:text-teal-300">
                  Commercials &amp; Status
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="md:col-span-2">
                    <label className={LABEL_CLS}>Commercials</label>
                    <input
                      className={FIELD_CLS}
                      value={commercials}
                      onChange={(e) => {
                        setCommercials(e.target.value);
                        markDirty();
                      }}
                      placeholder='e.g. "8.33% CTC" or "Monthly Billing"'
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLS}>Invoice Days (0–365)</label>
                    <input
                      inputMode="numeric"
                      className={FIELD_CLS}
                      value={invoiceDays}
                      onChange={(e) => {
                        setInvoiceDays(e.target.value.replace(/[^\d]/g, ""));
                        markDirty();
                      }}
                      placeholder="30"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className={LABEL_CLS}>Status</label>
                    <div className="flex gap-2">
                      {(["Active", "Inactive"] as const).map((val) => {
                        const active = status === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() => {
                              setStatus(val);
                              markDirty();
                            }}
                            className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                              active
                                ? val === "Active"
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200"
                                  : "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/60 dark:text-rose-200"
                                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            }`}
                          >
                            {val}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              <div className={SECTION_CLS}>
                <div className="mb-3 text-xs font-bold uppercase tracking-wider text-[#0d3b38] dark:text-teal-300">
                  Agreement Window
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label className={LABEL_CLS}>Agreement Enabled?</label>
                    <select
                      className={FIELD_CLS}
                      value={agreementEnabled ? "yes" : "no"}
                      onChange={(e) => {
                        setAgreementEnabled(e.target.value === "yes");
                        markDirty();
                      }}
                    >
                      <option value="no">No</option>
                      <option value="yes">Yes</option>
                    </select>
                  </div>
                  {agreementEnabled ? (
                    <>
                      <div>
                        <label className={LABEL_CLS}>Renewal Notice Days (1–365)</label>
                        <input
                          inputMode="numeric"
                          className={FIELD_CLS}
                          value={renewalNoticeDays}
                          onChange={(e) => {
                            setRenewalNoticeDays(e.target.value.replace(/[^\d]/g, ""));
                            markDirty();
                          }}
                          placeholder="30"
                        />
                      </div>
                      <div>
                        <label className={LABEL_CLS}>Agreement Start Date *</label>
                        <DatePicker
                          value={agreementStartDate}
                          onChange={(val) => {
                            setAgreementStartDate(val);
                            markDirty();
                          }}
                          aria-label="Agreement start date"
                        />
                      </div>
                      <div>
                        <label className={LABEL_CLS}>Agreement End Date *</label>
                        <DatePicker
                          value={agreementEndDate}
                          onChange={(val) => {
                            setAgreementEndDate(val);
                            markDirty();
                          }}
                          min={agreementStartDate}
                          aria-label="Agreement end date"
                        />
                      </div>
                    </>
                  ) : null}
                </div>
              </div>

              <div className={SECTION_CLS}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-[#0d3b38] dark:text-teal-300">
                    Point of Contacts (SPOC)
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setContacts((prev) => [
                        ...prev,
                        { _key: nextKey(), name: "", designation: "", email: "", phone: "" },
                      ]);
                      markDirty();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#0f766e]/30 bg-[#e6f4f1] px-2.5 py-1 text-xs font-semibold text-[#0f766e] hover:bg-[#d5ece7] dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Contact
                  </button>
                </div>

                {contacts.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No SPOC contacts added yet. Click &ldquo;Add Contact&rdquo; to add hiring managers or procurement contacts.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {contacts.map((c) => (
                      <div
                        key={c._key}
                        className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white p-2.5 md:grid-cols-12 dark:border-slate-700 dark:bg-slate-900"
                      >
                        <input
                          className={`${FIELD_CLS} md:col-span-3`}
                          placeholder="Name *"
                          value={c.name || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            setContacts((prev) =>
                              prev.map((x) => (x._key === c._key ? { ...x, name: val } : x))
                            );
                            markDirty();
                          }}
                        />
                        <input
                          className={`${FIELD_CLS} md:col-span-3`}
                          placeholder="Designation (e.g. Head of TA)"
                          value={c.designation || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            setContacts((prev) =>
                              prev.map((x) => (x._key === c._key ? { ...x, designation: val } : x))
                            );
                            markDirty();
                          }}
                        />
                        <input
                          className={`${FIELD_CLS} md:col-span-3`}
                          placeholder="Email"
                          value={c.email || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            setContacts((prev) =>
                              prev.map((x) => (x._key === c._key ? { ...x, email: val } : x))
                            );
                            markDirty();
                          }}
                        />
                        <input
                          className={`${FIELD_CLS} md:col-span-2`}
                          placeholder="Phone"
                          value={c.phone || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            setContacts((prev) =>
                              prev.map((x) => (x._key === c._key ? { ...x, phone: val } : x))
                            );
                            markDirty();
                          }}
                        />
                        <button
                          type="button"
                          aria-label={`Remove ${c.name || "contact"}`}
                          className="inline-flex items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-2 py-2 text-rose-700 hover:bg-rose-100 md:col-span-1 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                          onClick={() => {
                            setContacts((prev) => prev.filter((x) => x._key !== c._key));
                            markDirty();
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className={SECTION_CLS}>
                <label className={LABEL_CLS}>Internal Remarks</label>
                <textarea
                  className={`${FIELD_CLS} min-h-[84px] resize-y`}
                  value={remarks}
                  onChange={(e) => {
                    setRemarks(e.target.value);
                    markDirty();
                  }}
                  placeholder="Internal notes about this client account…"
                />
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => !submitting && onClose()}
                disabled={submitting}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-60"
              >
                {submitting ? "Saving…" : mode === "create" ? "Add Client" : "Save Client"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </ViewportPortal>
  );
}
