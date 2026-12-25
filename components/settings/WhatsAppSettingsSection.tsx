"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, MessageCircle, Save, Send, XCircle } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";

type TemplateRow = {
  id: number;
  key: string;
  meta_template_name: string;
  language_code: string;
  category: string;
  body_preview: string;
  variables_count: number;
  active: boolean;
};

type SettingsPayload = {
  enabled: boolean;
  flag_enabled: boolean;
  configured: boolean;
  api_version: string;
  default_country_code: string;
  phone_number_id_set: boolean;
  business_account_id_set: boolean;
  access_token_set: boolean;
  app_secret_set: boolean;
  verify_token_set: boolean;
  webhook_url: string;
  last_webhook_at: string | null;
  stats_30d: { outbound_30d: number; inbound_30d: number };
  templates: TemplateRow[];
  migration_required?: boolean;
};

export default function WhatsAppSettingsSection() {
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [testPhone, setTestPhone] = useState("");
  const [testTemplate, setTestTemplate] = useState("hello_world");
  const [testLang, setTestLang] = useState("en_US");
  const [testing, setTesting] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { meta_template_name: string; language_code: string; active: boolean }>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetchJson<SettingsPayload>("/api/settings/whatsapp");
      setData(res);
      const nextDrafts: typeof drafts = {};
      for (const tpl of res.templates) {
        nextDrafts[tpl.key] = {
          meta_template_name: tpl.meta_template_name,
          language_code: tpl.language_code,
          active: tpl.active,
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load WhatsApp settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveTemplate(key: string) {
    const d = drafts[key];
    if (!d) return;
    setSavingKey(key);
    setNotice(null);
    setError(null);
    try {
      await apiFetchJson("/api/settings/whatsapp", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, ...d }),
      });
      setNotice(`Saved template mapping for "${key}".`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save template.");
    } finally {
      setSavingKey(null);
    }
  }

  async function sendTest() {
    if (!testPhone.trim()) return;
    setTesting(true);
    setNotice(null);
    setError(null);
    try {
      const res = await apiFetchJson<{ messageId: string; to: string }>("/api/settings/whatsapp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toPhone: testPhone.trim(), templateName: testTemplate.trim(), languageCode: testLang.trim() }),
      });
      setNotice(`Test message sent to ${res.to} (Meta ID: ${res.messageId}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test send failed.");
    } finally {
      setTesting(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-6">
        <div className="h-5 w-48 animate-pulse rounded bg-[var(--ats-bg-panel-strong)]" />
        <div className="mt-4 h-24 animate-pulse rounded bg-[var(--ats-bg-panel)]" />
      </div>
    );
  }

  if (!data) return null;

  const envItems = [
    { label: "WHATSAPP_ENABLED=true", ok: data.flag_enabled },
    { label: "WHATSAPP_PHONE_NUMBER_ID", ok: data.phone_number_id_set },
    { label: "WHATSAPP_BUSINESS_ACCOUNT_ID", ok: data.business_account_id_set },
    { label: "WHATSAPP_ACCESS_TOKEN", ok: data.access_token_set },
    { label: "WHATSAPP_APP_SECRET", ok: data.app_secret_set },
    { label: "WHATSAPP_VERIFY_TOKEN", ok: data.verify_token_set },
  ];

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-teal-50 text-[#0f766e]">
              <MessageCircle className="h-5 w-5" aria-hidden />
            </div>
            <div>
              <h2 className="text-base font-bold text-[var(--ats-text)]">Meta WhatsApp Cloud API</h2>
              <p className="text-xs text-[var(--ats-text-soft)]">
                Direct Meta integration (₹0/mo platform fee) · Default country {data.default_country_code} · Graph {data.api_version}
              </p>
            </div>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
              data.enabled
                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {data.enabled ? "Active" : "Disabled / Setup pending"}
          </span>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3">
            <div className="text-[11px] text-[var(--ats-text-soft)]">Outbound (30d)</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-[var(--ats-text)]">{data.stats_30d.outbound_30d}</div>
          </div>
          <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3">
            <div className="text-[11px] text-[var(--ats-text-soft)]">Inbound replies (30d)</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-[var(--ats-text)]">{data.stats_30d.inbound_30d}</div>
          </div>
          <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3">
            <div className="text-[11px] text-[var(--ats-text-soft)]">Last webhook</div>
            <div className="mt-1 text-xs font-semibold text-[var(--ats-text)]">
              {data.last_webhook_at ? new Date(data.last_webhook_at).toLocaleString("en-IN") : "None yet"}
            </div>
          </div>
        </div>

        {/* Webhook callback URL */}
        <div className="mt-4 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ats-text-soft)]">
            Meta Webhook Callback URL
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <code className="flex-1 truncate rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-3 py-1.5 text-xs text-[var(--ats-text)]">
              {data.webhook_url}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(data.webhook_url);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--ats-text)] hover:bg-[var(--ats-bg-panel-strong)]"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        {/* Env checklist */}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {envItems.map((item) => (
            <div
              key={item.label}
              className="flex items-center gap-2 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2 text-xs"
            >
              {item.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden />
              ) : (
                <XCircle className="h-4 w-4 shrink-0 text-amber-500" aria-hidden />
              )}
              <code className="truncate text-[var(--ats-text)]">{item.label}</code>
            </div>
          ))}
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-700">
          {notice}
        </div>
      ) : null}

      {/* Test sender */}
      <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
        <h3 className="text-sm font-semibold text-[var(--ats-text)]">Send test message</h3>
        <p className="mt-0.5 text-xs text-[var(--ats-text-soft)]">
          Verify live Meta connectivity by sending a template (e.g. Meta&apos;s default <code className="font-mono">hello_world</code>) to your own number.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <input
            type="text"
            value={testPhone}
            onChange={(e) => setTestPhone(e.target.value)}
            placeholder="9876543210 or +91..."
            className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2 text-sm text-[var(--ats-text)]"
          />
          <input
            type="text"
            value={testTemplate}
            onChange={(e) => setTestTemplate(e.target.value)}
            placeholder="hello_world"
            className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2 text-sm text-[var(--ats-text)]"
          />
          <input
            type="text"
            value={testLang}
            onChange={(e) => setTestLang(e.target.value)}
            placeholder="en_US"
            className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2 text-sm text-[var(--ats-text)]"
          />
        </div>
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            disabled={testing || !data.enabled || !testPhone.trim()}
            onClick={() => void sendTest()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#0d9488] disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" aria-hidden />
            {testing ? "Sending…" : "Send test"}
          </button>
        </div>
      </div>

      {/* Template mappings */}
      {data.templates.length > 0 ? (
        <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-[var(--ats-text)]">Approved Utility template mappings</h3>
          <div className="mt-3 space-y-3">
            {data.templates.map((tpl) => {
              const d = drafts[tpl.key] || {
                meta_template_name: tpl.meta_template_name,
                language_code: tpl.language_code,
                active: tpl.active,
              };
              return (
                <div
                  key={tpl.key}
                  className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--ats-text)]">{tpl.key}</span>
                    <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-700">
                      {tpl.category} · {tpl.variables_count} vars
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--ats-text-soft)]">{tpl.body_preview}</p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={d.meta_template_name}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [tpl.key]: { ...d, meta_template_name: e.target.value },
                        }))
                      }
                      className="min-w-[180px] flex-1 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--ats-text)]"
                    />
                    <input
                      type="text"
                      value={d.language_code}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [tpl.key]: { ...d, language_code: e.target.value },
                        }))
                      }
                      className="w-20 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--ats-text)]"
                    />
                    <label className="inline-flex items-center gap-1.5 text-xs text-[var(--ats-text-muted)]">
                      <input
                        type="checkbox"
                        checked={d.active}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [tpl.key]: { ...d, active: e.target.checked },
                          }))
                        }
                      />
                      Active
                    </label>
                    <button
                      type="button"
                      disabled={savingKey === tpl.key}
                      onClick={() => void saveTemplate(tpl.key)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d9488] disabled:opacity-50"
                    >
                      <Save className="h-3 w-3" aria-hidden />
                      Save
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
