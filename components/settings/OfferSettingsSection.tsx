"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Copy, FileSignature, Plus, Save, AlertCircle, Upload, Trash2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { buildSampleOfferValues, renderOfferTemplate, type OfferMergeFieldDef } from "@/lib/offers/templates";

type BrandSettings = {
  company_name: string;
  tagline: string;
  phone: string;
  email: string;
  website: string;
  address_line_1: string;
  address_line_2: string;
  default_signatory_name: string;
  default_signatory_title: string;
  has_signature_image: boolean;
};

type EsignStatus = {
  defaultProvider: "built_in" | "zoho_sign" | "docusign";
  providers: {
    built_in: { configured: boolean; label: string };
    zoho_sign: { configured: boolean; baseUrl: string; webhookConfigured: boolean; label: string };
    docusign: { configured: boolean; baseUrl: string; webhookConfigured: boolean; label: string };
  };
  webhooks: { zoho_sign: string; docusign: string };
};

type OfferTemplate = {
  id: number;
  name: string;
  employment_type: string;
  subject_template: string;
  body_template: string;
  default_expiry_days: number;
  is_default: boolean;
};

export default function OfferSettingsSection() {
  const [esign, setEsign] = useState<EsignStatus | null>(null);
  const [brand, setBrand] = useState<BrandSettings | null>(null);
  const [brandSaving, setBrandSaving] = useState(false);
  const [templates, setTemplates] = useState<OfferTemplate[]>([]);
  const [mergeFields, setMergeFields] = useState<OfferMergeFieldDef[]>([]);
  const [selectedId, setSelectedId] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState({
    name: "",
    employment_type: "Full Time",
    subject_template: "Offer of Employment: {{designation}} at {{company_name}}",
    body_template: "Dear {{candidate_name}},\n\nWe are pleased to offer you {{designation}} with CTC {{ctc_annual}}.",
    default_expiry_days: 7,
    is_default: false,
  });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [esignRes, tplRes, brandRes] = await Promise.all([
        apiFetchJson<EsignStatus>("/api/settings/esign"),
        apiFetchJson<{ templates: OfferTemplate[]; merge_fields: OfferMergeFieldDef[] }>("/api/offer-templates"),
        apiFetchJson<{ branding: BrandSettings }>("/api/settings/offer-branding").catch(() => null),
      ]);
      setEsign(esignRes);
      setTemplates(tplRes.templates || []);
      setMergeFields(tplRes.merge_fields || []);
      if (brandRes?.branding) setBrand(brandRes.branding);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load offer settings.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const preview = useMemo(() => {
    const sample = buildSampleOfferValues();
    return {
      subject: renderOfferTemplate(draft.subject_template, sample),
      body: renderOfferTemplate(draft.body_template, sample),
    };
  }, [draft.subject_template, draft.body_template]);

  function startEdit(t: OfferTemplate) {
    setSelectedId(t.id);
    setDraft({
      name: t.name,
      employment_type: t.employment_type,
      subject_template: t.subject_template,
      body_template: t.body_template,
      default_expiry_days: t.default_expiry_days,
      is_default: t.is_default,
    });
    setNotice(null);
    setError(null);
  }

  async function saveTemplate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (selectedId === "new") {
        await apiFetchJson("/api/offer-templates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draft),
        });
        setNotice("Template created.");
      } else if (typeof selectedId === "number") {
        await apiFetchJson(`/api/offer-templates/${selectedId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draft),
        });
        setNotice("Template saved.");
      }
      await load();
      setSelectedId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save template.");
    } finally {
      setSaving(false);
    }
  }

  async function saveBranding(e: React.FormEvent) {
    e.preventDefault();
    if (!brand) return;
    setBrandSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetchJson<{ branding: BrandSettings }>("/api/settings/offer-branding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(brand),
      });
      setBrand(res.branding);
      setNotice("Offer letterhead & signatory saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save letterhead settings.");
    } finally {
      setBrandSaving(false);
    }
  }

  async function uploadSignature(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBrandSaving(true);
    setError(null);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.set("signature", file);
      const res = await fetch("/api/settings/offer-branding", { method: "PATCH", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Upload failed");
      if (data.branding) setBrand(data.branding as BrandSettings);
      setNotice("Authorized signature image uploaded.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload signature.");
    } finally {
      setBrandSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {brand ? (
        <form onSubmit={saveBranding} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Official Letterhead & Signatory (4-Page PDF)</h2>
              <p className="text-xs text-slate-500">Printed on every page of your AASTHIX TALENT offer letters.</p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">
              <Upload className="h-3.5 w-3.5" aria-hidden />
              {brand.has_signature_image ? "Replace signature PNG" : "Upload signature PNG"}
              <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => void uploadSignature(e)} />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <input value={brand.company_name} onChange={(e) => setBrand((b) => b ? { ...b, company_name: e.target.value } : b)} placeholder="Company name" className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
            <input value={brand.tagline} onChange={(e) => setBrand((b) => b ? { ...b, tagline: e.target.value } : b)} placeholder="Tagline" className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
            <input value={brand.phone} onChange={(e) => setBrand((b) => b ? { ...b, phone: e.target.value } : b)} placeholder="Phone" className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
            <input value={brand.email} onChange={(e) => setBrand((b) => b ? { ...b, email: e.target.value } : b)} placeholder="Email" className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
            <input value={brand.website} onChange={(e) => setBrand((b) => b ? { ...b, website: e.target.value } : b)} placeholder="Website" className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
            <div className="grid grid-cols-2 gap-2">
              <input value={brand.default_signatory_name} onChange={(e) => setBrand((b) => b ? { ...b, default_signatory_name: e.target.value } : b)} placeholder="Signatory name" className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
              <input value={brand.default_signatory_title} onChange={(e) => setBrand((b) => b ? { ...b, default_signatory_title: e.target.value } : b)} placeholder="Title (DIRECTOR)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
            </div>
            <input value={brand.address_line_1} onChange={(e) => setBrand((b) => b ? { ...b, address_line_1: e.target.value } : b)} placeholder="Address line 1" className="sm:col-span-2 rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
            <input value={brand.address_line_2} onChange={(e) => setBrand((b) => b ? { ...b, address_line_2: e.target.value } : b)} placeholder="Address line 2" className="sm:col-span-2 rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {brand.has_signature_image ? (
              <button
                type="button"
                onClick={async () => {
                  const res = await apiFetchJson<{ branding: BrandSettings }>("/api/settings/offer-branding", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ clear_signature: true }),
                  });
                  setBrand(res.branding);
                  setNotice("Signature image removed.");
                }}
                className="inline-flex items-center gap-1 text-xs text-rose-600 hover:underline"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden /> Remove signature image
              </button>
            ) : (
              <span className="text-[11px] text-slate-500">No signature image uploaded yet (blank space printed).</span>
            )}
            <button type="submit" disabled={brandSaving} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
              <Save className="h-3.5 w-3.5" aria-hidden />
              {brandSaving ? "Saving..." : "Save letterhead"}
            </button>
          </div>
        </form>
      ) : null}

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center gap-2.5">
          <FileSignature className="h-5 w-5 text-indigo-600 dark:text-indigo-400" aria-hidden />
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">E-Signature Providers</h2>
            <p className="text-xs text-slate-500">
              Built-in secure e-signature works immediately. Connect Zoho Sign or DocuSign via Railway env vars.
            </p>
          </div>
        </div>

        {esign ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {(["built_in", "zoho_sign", "docusign"] as const).map((key) => {
              const p = esign.providers[key];
              const webhook = key === "zoho_sign" ? esign.webhooks.zoho_sign : key === "docusign" ? esign.webhooks.docusign : null;
              return (
                <div key={key} className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-700">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">{p.label}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        p.configured
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {p.configured ? "Ready" : "Not configured"}
                    </span>
                  </div>
                  {esign.defaultProvider === key ? (
                    <div className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                      Default provider
                    </div>
                  ) : null}
                  {webhook ? (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(webhook);
                        setNotice(`Copied ${p.label} webhook URL.`);
                      }}
                      className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      <Copy className="h-3 w-3" aria-hidden />
                      Copy webhook URL
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      {error ? (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
          {notice}
        </div>
      ) : null}

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Offer Letter Templates</h2>
            <p className="text-xs text-slate-500">Click any merge field chip to insert dynamic compensation or role values.</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedId("new");
              setDraft({
                name: "",
                employment_type: "Full Time",
                subject_template: "Offer of Employment: {{designation}} at {{company_name}}",
                body_template: "Dear {{candidate_name}},\n\nWe are delighted to offer you {{designation}} with annual CTC {{ctc_annual}}.",
                default_expiry_days: 7,
                is_default: false,
              });
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            New template
          </button>
        </div>

        <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
          {templates.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 py-2.5">
              <div>
                <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                  {t.name}
                  {t.is_default ? (
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">
                      Default
                    </span>
                  ) : null}
                </div>
                <div className="text-xs text-slate-500">{t.employment_type} · Expires in {t.default_expiry_days}d</div>
              </div>
              <button
                type="button"
                onClick={() => startEdit(t)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Edit
              </button>
            </li>
          ))}
        </ul>

        {selectedId !== null ? (
          <form onSubmit={saveTemplate} className="mt-5 space-y-4 border-t border-slate-200 pt-5 dark:border-slate-700">
            <div className="grid gap-3 sm:grid-cols-3">
              <input
                required
                placeholder="Template name"
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
              />
              <input
                placeholder="Employment type"
                value={draft.employment_type}
                onChange={(e) => setDraft((d) => ({ ...d, employment_type: e.target.value }))}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
              />
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={draft.is_default}
                  onChange={(e) => setDraft((d) => ({ ...d, is_default: e.target.checked }))}
                />
                Set as default
              </label>
            </div>

            <input
              required
              value={draft.subject_template}
              onChange={(e) => setDraft((d) => ({ ...d, subject_template: e.target.value }))}
              placeholder="Email & letter subject"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
            />

            <div className="flex flex-wrap gap-1.5">
              {mergeFields.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  title={f.description}
                  onClick={() => setDraft((d) => ({ ...d, body_template: `${d.body_template} {{${f.key}}}` }))}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  {`{{${f.key}}}`}
                </button>
              ))}
            </div>

            <textarea
              required
              rows={8}
              value={draft.body_template}
              onChange={(e) => setDraft((d) => ({ ...d, body_template: e.target.value }))}
              className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
            />

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-700 dark:bg-slate-950">
              <div className="mb-1 font-semibold text-slate-700 dark:text-slate-300">Live Preview: {preview.subject}</div>
              <pre className="whitespace-pre-wrap font-sans text-slate-600 dark:text-slate-400">{preview.body}</pre>
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSelectedId(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-600">
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                <Save className="h-3.5 w-3.5" aria-hidden />
                {saving ? "Saving..." : "Save template"}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
