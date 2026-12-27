"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCheck,
  Clock,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  ShieldOff,
  Sparkles,
} from "lucide-react";
import { motion } from "framer-motion";
import { apiFetchJson } from "@/lib/apiClient";
import { formatDateTimeIST } from "@/components/candidate/profileTypes";
import { triageInboundWhatsApp } from "@/lib/whatsapp/intentTriage";
import { ATS_EASE } from "@/components/ui/MotionPrimitives";

type WhatsAppTemplate = {
  id: number;
  key: string;
  meta_template_name: string;
  language_code: string;
  category: string;
  body_preview: string;
  variables_count: number;
  active: boolean;
};

type WhatsAppMessage = {
  id: number;
  candidate_id: number;
  application_id: number | null;
  direction: "outbound" | "inbound";
  message_type: "template" | "text";
  template_name: string | null;
  body_text: string;
  phone_e164: string;
  status: "queued" | "sent" | "delivered" | "read" | "failed" | "received";
  error_code: string | null;
  error_message: string | null;
  created_at: string;
};

type ThreadPayload = {
  candidate: {
    id: number;
    full_name: string;
    phone: string | null;
    phone_e164: string | null;
    whatsapp_opt_in: boolean;
    whatsapp_opt_in_at: string | null;
    whatsapp_opt_in_source: string | null;
    whatsapp_opted_out_at: string | null;
  };
  messages: WhatsAppMessage[];
  templates: WhatsAppTemplate[];
  window_open: boolean;
  window_expires_at: string | null;
  enabled: boolean;
};

function statusBadge(msg: WhatsAppMessage) {
  if (msg.direction === "inbound") return null;
  if (msg.status === "read") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] text-sky-300" title="Read">
        <CheckCheck className="h-3 w-3" aria-hidden /> Read
      </span>
    );
  }
  if (msg.status === "delivered") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] text-teal-200" title="Delivered">
        <CheckCheck className="h-3 w-3" aria-hidden /> Delivered
      </span>
    );
  }
  if (msg.status === "sent") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] text-teal-100/80" title="Sent">
        <Check className="h-3 w-3" aria-hidden /> Sent
      </span>
    );
  }
  if (msg.status === "failed") {
    return (
      <span
        className="inline-flex items-center gap-0.5 text-[10px] text-rose-200"
        title={msg.error_message || msg.error_code || "Delivery failed"}
      >
        <AlertCircle className="h-3 w-3" aria-hidden /> Failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 text-[10px] text-teal-100/70">
      <Clock className="h-3 w-3" aria-hidden /> Queued
    </span>
  );
}

export default function CandidateWhatsAppTab({
  candidateId,
  candidateName,
  jobTitle,
  applicationId,
  canManage,
}: {
  candidateId: number;
  candidateName: string;
  jobTitle?: string | null;
  applicationId?: number | null;
  canManage: boolean;
}) {
  const [data, setData] = useState<ThreadPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedTemplateKey, setSelectedTemplateKey] = useState("interview_scheduled");
  const [paramValues, setParamValues] = useState<string[]>([]);
  const [replyText, setReplyText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetchJson<ThreadPayload>(`/api/candidates/${candidateId}/whatsapp`);
      setData(res);
      if (res.templates.length > 0 && !res.templates.some((t) => t.key === selectedTemplateKey)) {
        setSelectedTemplateKey(res.templates[0].key);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load WhatsApp thread.");
    } finally {
      setLoading(false);
    }
  }, [candidateId, selectedTemplateKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeTemplate = useMemo(
    () => data?.templates.find((t) => t.key === selectedTemplateKey) || data?.templates[0] || null,
    [data?.templates, selectedTemplateKey]
  );

  useEffect(() => {
    if (!activeTemplate) return;
    const count = activeTemplate.variables_count;
    const defaults = [
      candidateName || "Candidate",
      jobTitle || "the role",
      activeTemplate.key === "interview_scheduled" ? "Aasthix Talent" : "",
      "",
      "",
    ];
    setParamValues(Array.from({ length: count }, (_, idx) => defaults[idx] || ""));
  }, [activeTemplate, candidateName, jobTitle]);

  const previewText = useMemo(() => {
    if (!activeTemplate) return "";
    return activeTemplate.body_preview.replace(/\{\{(\d+)\}\}/g, (_, raw) => {
      const idx = Number(raw) - 1;
      const val = paramValues[idx]?.trim();
      return val ? val : `{{${raw}}}`;
    });
  }, [activeTemplate, paramValues]);

  const latestInboundTriage = useMemo(() => {
    const msgs = data?.messages || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].direction === "inbound") {
        return triageInboundWhatsApp(msgs[i].body_text, {
          candidateName,
          jobTitle,
        });
      }
    }
    return null;
  }, [data?.messages, candidateName, jobTitle]);

  async function toggleOptIn(nextOptIn: boolean) {
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await apiFetchJson(`/api/candidates/${candidateId}/whatsapp`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ optIn: nextOptIn }),
      });
      setActionSuccess(nextOptIn ? "WhatsApp opt-in recorded." : "Candidate opted out of WhatsApp.");
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to update opt-in preference.");
    } finally {
      setBusy(false);
    }
  }

  async function sendTemplate() {
    if (!activeTemplate) return;
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await apiFetchJson(`/api/candidates/${candidateId}/whatsapp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "template",
          templateKey: activeTemplate.key,
          bodyParams: paramValues,
          applicationId: applicationId ?? null,
        }),
      });
      setActionSuccess("WhatsApp template sent.");
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to send WhatsApp template.");
    } finally {
      setBusy(false);
    }
  }

  async function sendReply() {
    if (!replyText.trim()) return;
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await apiFetchJson(`/api/candidates/${candidateId}/whatsapp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "text",
          body: replyText.trim(),
          applicationId: applicationId ?? null,
        }),
      });
      setReplyText("");
      setActionSuccess("Reply sent.");
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to send reply.");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="space-y-3">
        <div className="h-12 animate-pulse rounded-xl bg-[var(--ats-bg-panel)]" />
        <div className="h-40 animate-pulse rounded-xl bg-[var(--ats-bg-panel)]" />
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const optedIn = data.candidate.whatsapp_opt_in;
  const canSend = canManage && data.enabled && optedIn && Boolean(data.candidate.phone_e164);

  return (
    <div className="space-y-4">
      {/* Status bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <MessageCircle className="h-4 w-4 text-[var(--ats-primary-text)]" aria-hidden />
          <span className="font-semibold text-[var(--ats-text)]">
            {data.candidate.phone_e164 || "No valid WhatsApp number"}
          </span>
          {optedIn ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-semibold text-emerald-700">
              <ShieldCheck className="h-3 w-3" aria-hidden /> Opted in
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-semibold text-amber-800">
              <ShieldOff className="h-3 w-3" aria-hidden /> Not opted in
            </span>
          )}
          {data.window_open && data.window_expires_at ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 font-medium text-sky-700">
              24h reply open until {formatDateTimeIST(data.window_expires_at)} IST
            </span>
          ) : (
            <span className="text-[var(--ats-text-soft)]">24h reply window closed — use Utility template</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canManage ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleOptIn(!optedIn)}
              className="rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ats-text)] transition hover:bg-[var(--ats-bg-panel-strong)] disabled:opacity-50"
            >
              {optedIn ? "Mark opted out" : "Record opt-in"}
            </button>
          ) : null}
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ats-text-muted)] transition hover:text-[var(--ats-text)]"
            aria-label="Refresh WhatsApp thread"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} aria-hidden />
            Refresh
          </button>
        </div>
      </div>

      {!data.enabled ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          Meta WhatsApp Cloud API is currently disabled (<code className="font-mono">WHATSAPP_ENABLED=false</code>).
          Configure credentials in Railway and check <strong>Settings → WhatsApp</strong> once Meta approves your account.
        </div>
      ) : null}

      {actionError ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {actionError}
        </div>
      ) : null}
      {actionSuccess ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700">
          {actionSuccess}
        </div>
      ) : null}

      {/* Conversation thread */}
      <div className="max-h-[380px] space-y-2.5 overflow-y-auto rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-4">
        {data.messages.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--ats-text-soft)]">
            No WhatsApp messages yet. Send an approved Utility template below to start the conversation.
          </div>
        ) : (
          data.messages.map((msg) => {
            const isOut = msg.direction === "outbound";
            const triage = !isOut ? triageInboundWhatsApp(msg.body_text, { candidateName, jobTitle }) : null;
            const toneClass =
              triage?.tone === "emerald"
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                : triage?.tone === "amber"
                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                  : triage?.tone === "rose"
                    ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                    : triage?.tone === "sky"
                      ? "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"
                      : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
            return (
              <div key={msg.id} className={`flex ${isOut ? "justify-end" : "justify-start"}`}>
                <div
                  className={[
                    "max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-sm",
                    isOut
                      ? "bg-[#0f766e] text-white"
                      : "border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] text-[var(--ats-text)]",
                  ].join(" ")}
                >
                  {msg.template_name ? (
                    <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide opacity-75">
                      Template · {msg.template_name}
                    </div>
                  ) : triage && triage.intent !== "general" ? (
                    <div className="mb-1 flex items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${toneClass}`}>
                        {triage.label}
                      </span>
                    </div>
                  ) : null}
                  <p className="whitespace-pre-wrap break-words">{msg.body_text}</p>
                  <div className="mt-1.5 flex items-center justify-end gap-2 text-[10px] opacity-80">
                    <span>{formatDateTimeIST(msg.created_at)} IST</span>
                    {statusBadge(msg)}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Free-form reply composer (24h window only) */}
      {canManage && data.window_open ? (
        <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-3.5">
          {latestInboundTriage && latestInboundTriage.suggested_replies.length > 0 ? (
            <div className="mb-2.5 space-y-1.5">
              <div className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
                <Sparkles className="h-3 w-3 text-[#0f766e]" aria-hidden />
                Smart replies · {latestInboundTriage.label}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {latestInboundTriage.suggested_replies.map((reply, idx) => (
                  <motion.button
                    key={reply}
                    type="button"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.18, delay: idx * 0.04, ease: ATS_EASE }}
                    onClick={() => setReplyText(reply)}
                    className="rounded-full border border-teal-200 bg-teal-50/70 px-3 py-1 text-left text-[11px] font-medium text-teal-900 transition hover:border-[#0f766e] hover:bg-teal-100/80 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200 dark:hover:bg-teal-900/50"
                  >
                    {reply.length > 68 ? `${reply.slice(0, 68)}…` : reply}
                  </motion.button>
                ))}
              </div>
            </div>
          ) : null}
          <label htmlFor="wa-reply-input" className="mb-1.5 block text-xs font-semibold text-[var(--ats-text)]">
            Reply (free-form — 24h window open)
          </label>
          <div className="flex gap-2">
            <input
              id="wa-reply-input"
              type="text"
              value={replyText}
              disabled={busy || !canSend}
              onChange={(e) => setReplyText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendReply();
                }
              }}
              placeholder="Write a quick reply…"
              className="flex-1 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2 text-sm text-[var(--ats-text)] outline-none focus:border-[#0f766e] focus:ring-2 focus:ring-[var(--ats-focus)]"
            />
            <button
              type="button"
              disabled={busy || !canSend || !replyText.trim()}
              onClick={() => void sendReply()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#0d9488] disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" aria-hidden />
              Send
            </button>
          </div>
        </div>
      ) : null}

      {/* Utility template sender */}
      {canManage && activeTemplate ? (
        <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ats-text-muted)]">
              Send approved Utility template
            </h4>
            <select
              value={selectedTemplateKey}
              onChange={(e) => setSelectedTemplateKey(e.target.value)}
              aria-label="WhatsApp template"
              className="rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-2.5 py-1.5 text-xs font-medium text-[var(--ats-text)]"
            >
              {data.templates.map((tpl) => (
                <option key={tpl.key} value={tpl.key}>
                  {tpl.meta_template_name} ({tpl.category})
                </option>
              ))}
            </select>
          </div>

          {paramValues.length > 0 ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {paramValues.map((val, idx) => (
                <label key={idx} className="block text-[11px] text-[var(--ats-text-soft)]">
                  Variable {`{{${idx + 1}}}`}
                  <input
                    type="text"
                    value={val}
                    onChange={(e) =>
                      setParamValues((prev) => prev.map((cur, i) => (i === idx ? e.target.value : cur)))
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ats-text)]"
                  />
                </label>
              ))}
            </div>
          ) : null}

          <div className="mt-3 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2 text-xs text-[var(--ats-text-muted)]">
            <span className="font-semibold text-[var(--ats-text)]">Preview: </span>
            {previewText}
          </div>

          <div className="mt-3 flex justify-end">
            <button
              type="button"
              disabled={busy || !canSend}
              onClick={() => void sendTemplate()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#0d9488] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" aria-hidden />
              {busy ? "Sending…" : "Send template"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
