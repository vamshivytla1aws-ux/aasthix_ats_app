import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";
import {
  extractLast10Digits,
  getWhatsAppConfig,
  isWhatsAppEnabled,
  normalizePhoneToE164,
} from "@/lib/whatsapp/config";
import { sendWhatsAppTemplateMessage, sendWhatsAppTextMessage, type MetaSendResult } from "@/lib/whatsapp/client";

export type WhatsAppQueryable = Pick<PoolClient, "query">;

export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;
const SEND_LIMIT_PER_CANDIDATE_HOUR = 10;

const STATUS_RANK: Record<string, number> = {
  queued: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 2,
  received: 10,
};

const STOP_KEYWORDS = new Set([
  "stop",
  "unsubscribe",
  "optout",
  "opt out",
  "cancel",
  "end",
  "quit",
]);

export function parseStopKeyword(text: string | null | undefined): boolean {
  const normalized = String(text || "")
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+$/g, "")
    .replace(/\s+/g, " ");
  return STOP_KEYWORDS.has(normalized);
}

export function renderTemplatePreview(bodyPreview: string, params: string[]): string {
  return bodyPreview.replace(/\{\{(\d+)\}\}/g, (_, idxRaw) => {
    const idx = Number(idxRaw) - 1;
    return params[idx] !== undefined ? String(params[idx]) : `{{${idxRaw}}}`;
  });
}

export type WhatsAppTemplateRow = {
  id: number;
  key: string;
  meta_template_name: string;
  language_code: string;
  category: "UTILITY" | "MARKETING" | "AUTHENTICATION";
  body_preview: string;
  variables_count: number;
  active: boolean;
};

export type WhatsAppMessageRow = {
  id: number;
  candidate_id: number;
  application_id: number | null;
  direction: "outbound" | "inbound";
  message_type: "template" | "text";
  template_name: string | null;
  body_text: string;
  provider_message_id: string | null;
  phone_e164: string;
  status: "queued" | "sent" | "delivered" | "read" | "failed" | "received";
  error_code: string | null;
  error_message: string | null;
  sent_by_user_id: number | null;
  created_at: string;
  updated_at: string;
};

export type SendResult =
  | { ok: true; message: WhatsAppMessageRow }
  | { ok: false; status: number; code: string; error: string };

export async function getCandidateWhatsAppThread(
  candidateId: number,
  db: WhatsAppQueryable = pool
): Promise<{
  candidate: {
    id: number;
    full_name: string;
    phone: string | null;
    phone_e164: string | null;
    whatsapp_opt_in: boolean;
    whatsapp_opt_in_at: string | null;
    whatsapp_opt_in_source: string | null;
    whatsapp_opted_out_at: string | null;
  } | null;
  messages: WhatsAppMessageRow[];
  templates: WhatsAppTemplateRow[];
  window_open: boolean;
  window_expires_at: string | null;
  enabled: boolean;
}> {
  const cfg = getWhatsAppConfig();
  const cRes = await db.query(
    `SELECT id, full_name, phone, whatsapp_e164, whatsapp_opt_in, whatsapp_opt_in_at, whatsapp_opt_in_source, whatsapp_opted_out_at
     FROM candidates
     WHERE id = $1
     LIMIT 1`,
    [candidateId]
  );
  if (!cRes.rowCount) {
    return {
      candidate: null,
      messages: [],
      templates: [],
      window_open: false,
      window_expires_at: null,
      enabled: isWhatsAppEnabled(cfg),
    };
  }
  const c = cRes.rows[0] as Record<string, unknown>;
  const e164 =
    (typeof c.whatsapp_e164 === "string" && c.whatsapp_e164) ||
    normalizePhoneToE164(c.phone as string | null, cfg.defaultCountryCode);

  const [msgRes, tplRes] = await Promise.all([
    db.query(
      `SELECT id, candidate_id, application_id, direction, message_type, template_name, body_text,
              provider_message_id, phone_e164, status, error_code, error_message, sent_by_user_id, created_at, updated_at
       FROM whatsapp_messages
       WHERE candidate_id = $1
       ORDER BY created_at ASC, id ASC
       LIMIT 200`,
      [candidateId]
    ),
    db.query(
      `SELECT id, key, meta_template_name, language_code, category, body_preview, variables_count, active
       FROM whatsapp_templates
       WHERE active = TRUE
       ORDER BY key ASC`
    ),
  ]);

  const messages = msgRes.rows as WhatsAppMessageRow[];
  let lastInboundMs = 0;
  for (const m of messages) {
    if (m.direction === "inbound") {
      const ts = new Date(m.created_at).getTime();
      if (Number.isFinite(ts) && ts > lastInboundMs) lastInboundMs = ts;
    }
  }
  const expiresMs = lastInboundMs > 0 ? lastInboundMs + WHATSAPP_WINDOW_MS : 0;
  const windowOpen = expiresMs > Date.now();

  return {
    candidate: {
      id: Number(c.id),
      full_name: String(c.full_name || ""),
      phone: (c.phone as string | null) ?? null,
      phone_e164: e164,
      whatsapp_opt_in: Boolean(c.whatsapp_opt_in),
      whatsapp_opt_in_at: c.whatsapp_opt_in_at ? String(c.whatsapp_opt_in_at) : null,
      whatsapp_opt_in_source: c.whatsapp_opt_in_source ? String(c.whatsapp_opt_in_source) : null,
      whatsapp_opted_out_at: c.whatsapp_opted_out_at ? String(c.whatsapp_opted_out_at) : null,
    },
    messages,
    templates: tplRes.rows as WhatsAppTemplateRow[],
    window_open: windowOpen,
    window_expires_at: windowOpen ? new Date(expiresMs).toISOString() : null,
    enabled: isWhatsAppEnabled(cfg),
  };
}

export async function updateCandidateWhatsAppOptIn(params: {
  candidateId: number;
  optIn: boolean;
  actorUserId: number;
  source?: string;
  db?: WhatsAppQueryable;
}): Promise<{ ok: boolean; error?: string }> {
  const db = params.db || pool;
  const source = params.source || "recruiter_manual";
  const cRes = await db.query(`SELECT id, phone FROM candidates WHERE id = $1 LIMIT 1`, [params.candidateId]);
  if (!cRes.rowCount) return { ok: false, error: "Candidate not found." };
  const phoneE164 = normalizePhoneToE164(
    (cRes.rows[0] as { phone?: string | null }).phone,
    getWhatsAppConfig().defaultCountryCode
  );

  if (params.optIn) {
    await db.query(
      `UPDATE candidates
       SET whatsapp_opt_in = TRUE,
           whatsapp_opt_in_at = NOW(),
           whatsapp_opt_in_source = $2,
           whatsapp_opted_out_at = NULL,
           whatsapp_e164 = COALESCE($3, whatsapp_e164)
       WHERE id = $1`,
      [params.candidateId, source, phoneE164]
    );
  } else {
    await db.query(
      `UPDATE candidates
       SET whatsapp_opt_in = FALSE,
           whatsapp_opted_out_at = NOW(),
           whatsapp_opt_in_source = $2
       WHERE id = $1`,
      [params.candidateId, source]
    );
  }

  await writeAuditLog({
    actorUserId: params.actorUserId,
    action: "whatsapp.opt_in_updated",
    metadata: { candidate_id: params.candidateId, opt_in: params.optIn, source },
  });
  return { ok: true };
}

export async function sendCandidateWhatsAppTemplate(params: {
  candidateId: number;
  applicationId?: number | null;
  templateKey: string;
  bodyParams: string[];
  actorUserId: number | null;
  db?: WhatsAppQueryable;
  sendFn?: typeof sendWhatsAppTemplateMessage;
}): Promise<SendResult> {
  const db = params.db || pool;
  const cfg = getWhatsAppConfig();
  if (!params.sendFn && !isWhatsAppEnabled(cfg)) {
    return {
      ok: false,
      status: 503,
      code: "WHATSAPP_DISABLED",
      error: "WhatsApp Cloud API is not enabled yet. Set WHATSAPP_ENABLED=true and Meta credentials in server env.",
    };
  }

  const limit = checkSlidingRateLimit(
    `wa:cand:${params.candidateId}`,
    SEND_LIMIT_PER_CANDIDATE_HOUR,
    60 * 60 * 1000
  );
  if (!limit.allowed) {
    return {
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      error: "Too many WhatsApp messages sent to this candidate recently. Try again shortly.",
    };
  }

  const cRes = await db.query(
    `SELECT id, phone, whatsapp_e164, whatsapp_opt_in FROM candidates WHERE id = $1 LIMIT 1`,
    [params.candidateId]
  );
  if (!cRes.rowCount) {
    return { ok: false, status: 404, code: "NOT_FOUND", error: "Candidate not found." };
  }
  const cand = cRes.rows[0] as {
    id: number;
    phone: string | null;
    whatsapp_e164: string | null;
    whatsapp_opt_in: boolean;
  };
  if (!cand.whatsapp_opt_in) {
    return {
      ok: false,
      status: 409,
      code: "OPT_IN_REQUIRED",
      error: "Candidate has not opted in to WhatsApp updates.",
    };
  }

  const toE164 = cand.whatsapp_e164 || normalizePhoneToE164(cand.phone, cfg.defaultCountryCode);
  if (!toE164) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_PHONE",
      error: "Candidate does not have a valid WhatsApp phone number.",
    };
  }

  const tplRes = await db.query(
    `SELECT id, key, meta_template_name, language_code, category, body_preview, variables_count, active
     FROM whatsapp_templates
     WHERE key = $1 AND active = TRUE
     LIMIT 1`,
    [params.templateKey]
  );
  if (!tplRes.rowCount) {
    return { ok: false, status: 404, code: "TEMPLATE_NOT_FOUND", error: "Active WhatsApp template not found." };
  }
  const tpl = tplRes.rows[0] as WhatsAppTemplateRow;
  if (Number(tpl.variables_count) > 0 && params.bodyParams.length !== Number(tpl.variables_count)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_TEMPLATE_PARAMS",
      error: `Template "${tpl.key}" expects ${tpl.variables_count} variable(s), received ${params.bodyParams.length}.`,
    };
  }
  const rendered = renderTemplatePreview(tpl.body_preview, params.bodyParams);

  const insRes = await db.query(
    `INSERT INTO whatsapp_messages
       (candidate_id, application_id, direction, message_type, template_name, body_text, phone_e164, status, sent_by_user_id)
     VALUES ($1, $2, 'outbound', 'template', $3, $4, $5, 'queued', $6)
     RETURNING *`,
    [params.candidateId, params.applicationId ?? null, tpl.meta_template_name, rendered, toE164, params.actorUserId]
  );
  const queued = insRes.rows[0] as WhatsAppMessageRow;

  const sender = params.sendFn || sendWhatsAppTemplateMessage;
  const apiRes: MetaSendResult = await sender({
    toE164,
    templateName: tpl.meta_template_name,
    languageCode: tpl.language_code,
    bodyParams: params.bodyParams,
    config: cfg,
  });

  if (!apiRes.ok) {
    const upd = await db.query(
      `UPDATE whatsapp_messages
       SET status = 'failed', error_code = $2, error_message = $3, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [queued.id, apiRes.errorCode, apiRes.errorMessage]
    );
    return { ok: false, status: 502, code: apiRes.errorCode, error: apiRes.errorMessage || String(upd.rows[0]?.error_message || "") };
  }

  const finalRes = await db.query(
    `UPDATE whatsapp_messages
     SET status = 'sent', provider_message_id = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [queued.id, apiRes.messageId]
  );
  await db.query(
    `UPDATE candidates SET whatsapp_e164 = COALESCE(whatsapp_e164, $2) WHERE id = $1`,
    [params.candidateId, toE164]
  );

  await writeAuditLog({
    actorUserId: params.actorUserId,
    action: "whatsapp.message_sent",
    metadata: {
      candidate_id: params.candidateId,
      application_id: params.applicationId ?? null,
      template_key: tpl.key,
      template_name: tpl.meta_template_name,
      message_id: apiRes.messageId,
    },
  });

  return { ok: true, message: finalRes.rows[0] as WhatsAppMessageRow };
}

export async function sendCandidateWhatsAppReply(params: {
  candidateId: number;
  applicationId?: number | null;
  body: string;
  actorUserId: number;
  db?: WhatsAppQueryable;
  sendFn?: typeof sendWhatsAppTextMessage;
}): Promise<SendResult> {
  const db = params.db || pool;
  const cfg = getWhatsAppConfig();
  if (!params.sendFn && !isWhatsAppEnabled(cfg)) {
    return {
      ok: false,
      status: 503,
      code: "WHATSAPP_DISABLED",
      error: "WhatsApp Cloud API is not enabled yet.",
    };
  }

  const text = String(params.body || "").trim().slice(0, 4096);
  if (!text) {
    return { ok: false, status: 400, code: "EMPTY_BODY", error: "Reply message cannot be empty." };
  }

  const cRes = await db.query(
    `SELECT id, phone, whatsapp_e164, whatsapp_opt_in FROM candidates WHERE id = $1 LIMIT 1`,
    [params.candidateId]
  );
  if (!cRes.rowCount) {
    return { ok: false, status: 404, code: "NOT_FOUND", error: "Candidate not found." };
  }
  const cand = cRes.rows[0] as {
    id: number;
    phone: string | null;
    whatsapp_e164: string | null;
    whatsapp_opt_in: boolean;
  };
  if (!cand.whatsapp_opt_in) {
    return {
      ok: false,
      status: 409,
      code: "OPT_IN_REQUIRED",
      error: "Candidate has opted out of WhatsApp messages.",
    };
  }

  const lastInRes = await db.query(
    `SELECT created_at FROM whatsapp_messages
     WHERE candidate_id = $1 AND direction = 'inbound'
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [params.candidateId]
  );
  const lastInboundMs = lastInRes.rowCount
    ? new Date(String((lastInRes.rows[0] as { created_at: string }).created_at)).getTime()
    : 0;
  if (!lastInboundMs || Date.now() - lastInboundMs > WHATSAPP_WINDOW_MS) {
    return {
      ok: false,
      status: 409,
      code: "WINDOW_CLOSED",
      error: "The 24-hour reply window is closed. Send an approved Utility template instead.",
    };
  }

  const toE164 = cand.whatsapp_e164 || normalizePhoneToE164(cand.phone, cfg.defaultCountryCode);
  if (!toE164) {
    return { ok: false, status: 400, code: "INVALID_PHONE", error: "Invalid WhatsApp phone number." };
  }

  const insRes = await db.query(
    `INSERT INTO whatsapp_messages
       (candidate_id, application_id, direction, message_type, body_text, phone_e164, status, sent_by_user_id)
     VALUES ($1, $2, 'outbound', 'text', $3, $4, 'queued', $5)
     RETURNING *`,
    [params.candidateId, params.applicationId ?? null, text, toE164, params.actorUserId]
  );
  const queued = insRes.rows[0] as WhatsAppMessageRow;

  const sender = params.sendFn || sendWhatsAppTextMessage;
  const apiRes = await sender({ toE164, body: text, config: cfg });
  if (!apiRes.ok) {
    await db.query(
      `UPDATE whatsapp_messages
       SET status = 'failed', error_code = $2, error_message = $3, updated_at = NOW()
       WHERE id = $1`,
      [queued.id, apiRes.errorCode, apiRes.errorMessage]
    );
    return { ok: false, status: 502, code: apiRes.errorCode, error: apiRes.errorMessage };
  }

  const finalRes = await db.query(
    `UPDATE whatsapp_messages
     SET status = 'sent', provider_message_id = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [queued.id, apiRes.messageId]
  );
  await writeAuditLog({
    actorUserId: params.actorUserId,
    action: "whatsapp.message_sent",
    metadata: {
      candidate_id: params.candidateId,
      application_id: params.applicationId ?? null,
      message_type: "text",
      message_id: apiRes.messageId,
    },
  });
  return { ok: true, message: finalRes.rows[0] as WhatsAppMessageRow };
}

type MetaWebhookPayload = {
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        statuses?: Array<{
          id?: string;
          status?: string;
          errors?: Array<{ code?: number | string; title?: string; message?: string }>;
        }>;
        messages?: Array<{
          id?: string;
          from?: string;
          type?: string;
          timestamp?: string;
          text?: { body?: string };
          button?: { text?: string };
        }>;
      };
    }>;
  }>;
};

export async function handleIncomingWhatsAppWebhook(
  payload: MetaWebhookPayload,
  db: WhatsAppQueryable = pool
): Promise<{ statusesProcessed: number; messagesProcessed: number; optOuts: number }> {
  let statusesProcessed = 0;
  let messagesProcessed = 0;
  let optOuts = 0;

  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value;
      if (!value) continue;

      // 1. Delivery / read status updates (monotonic)
      for (const st of value.statuses || []) {
        const wamid = String(st.id || "").trim();
        const nextStatus = String(st.status || "").trim().toLowerCase();
        if (!wamid || !["sent", "delivered", "read", "failed"].includes(nextStatus)) continue;

        const existing = await db.query(
          `SELECT id, status FROM whatsapp_messages WHERE provider_message_id = $1 LIMIT 1`,
          [wamid]
        );
        if (!existing.rowCount) continue;
        const row = existing.rows[0] as { id: number; status: string };
        const curRank = STATUS_RANK[row.status] ?? 0;
        const nextRank = STATUS_RANK[nextStatus] ?? 0;
        // Advance monotonically; allow 'failed' only before delivered/read.
        const shouldUpdate =
          (nextStatus === "failed" && curRank < STATUS_RANK.delivered) ||
          (nextStatus !== "failed" && nextRank > curRank);
        if (!shouldUpdate) continue;

        const errObj = st.errors?.[0];
        await db.query(
          `UPDATE whatsapp_messages
           SET status = $2,
               error_code = CASE WHEN $2 = 'failed' THEN $3 ELSE error_code END,
               error_message = CASE WHEN $2 = 'failed' THEN $4 ELSE error_message END,
               raw_status_json = $5::jsonb,
               updated_at = NOW()
           WHERE id = $1`,
          [
            row.id,
            nextStatus,
            errObj?.code != null ? String(errObj.code) : null,
            errObj ? String(errObj.title || errObj.message || "").slice(0, 300) : null,
            JSON.stringify(st),
          ]
        );
        statusesProcessed += 1;
      }

      // 2. Inbound candidate messages
      for (const msg of value.messages || []) {
        const wamid = String(msg.id || "").trim();
        if (!wamid) continue;

        const eventKey = `msg:${wamid}`;
        const dedupeRes = await db.query(
          `INSERT INTO whatsapp_webhook_events (event_key, event_type)
           VALUES ($1, 'message')
           ON CONFLICT (event_key) DO NOTHING
           RETURNING id`,
          [eventKey]
        );
        if (!dedupeRes.rowCount) continue;

        const fromE164 = normalizePhoneToE164(msg.from ? `+${String(msg.from).replace(/\D/g, "")}` : null);
        if (!fromE164) continue;
        const last10 = extractLast10Digits(fromE164);

        const bodyText = String(
          msg.text?.body || msg.button?.text || `[${msg.type || "message"}]`
        )
          .trim()
          .slice(0, 4096);

        // Match candidate by whatsapp_e164 first, then trailing 10 digits on phone
        const candRes = await db.query(
          `SELECT id, full_name, created_by_user_id, whatsapp_opt_in
           FROM candidates
           WHERE whatsapp_e164 = $1
              OR ($2::text IS NOT NULL AND RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g'), 10) = $2)
           ORDER BY (CASE WHEN whatsapp_e164 = $1 THEN 0 ELSE 1 END), id DESC
           LIMIT 1`,
          [fromE164, last10]
        );
        if (!candRes.rowCount) continue;

        const cand = candRes.rows[0] as {
          id: number;
          full_name: string;
          created_by_user_id: number | null;
          whatsapp_opt_in: boolean;
        };

        const appRes = await db.query(
          `SELECT id, assigned_recruiter_user_id, created_by_user_id
           FROM applications
           WHERE candidate_id = $1
           ORDER BY updated_at DESC NULLS LAST, id DESC
           LIMIT 1`,
          [cand.id]
        );
        const appRow = appRes.rows[0] as
          | { id: number; assigned_recruiter_user_id: number | null; created_by_user_id: number | null }
          | undefined;

        const tsSeconds = Number(msg.timestamp);
        const createdAt =
          Number.isFinite(tsSeconds) && tsSeconds > 0
            ? new Date(tsSeconds * 1000).toISOString()
            : new Date().toISOString();

        const insMsg = await db.query(
          `INSERT INTO whatsapp_messages
             (candidate_id, application_id, direction, message_type, body_text, provider_message_id, phone_e164, status, created_at, updated_at)
           VALUES ($1, $2, 'inbound', 'text', $3, $4, $5, 'received', $6::timestamptz, $6::timestamptz)
           ON CONFLICT (provider_message_id) DO NOTHING
           RETURNING id`,
          [cand.id, appRow?.id ?? null, bodyText, wamid, fromE164, createdAt]
        );
        if (!insMsg.rowCount) continue;
        messagesProcessed += 1;

        if (parseStopKeyword(bodyText)) {
          await db.query(
            `UPDATE candidates
             SET whatsapp_opt_in = FALSE,
                 whatsapp_opted_out_at = NOW(),
                 whatsapp_opt_in_source = 'stop_keyword',
                 whatsapp_e164 = COALESCE(whatsapp_e164, $2)
             WHERE id = $1`,
            [cand.id, fromE164]
          );
          await writeAuditLog({
            actorUserId: null,
            action: "whatsapp.opted_out_keyword",
            metadata: { candidate_id: cand.id, keyword: bodyText.slice(0, 40) },
          });
          optOuts += 1;
        } else {
          // Candidate initiated/replied -> ensure e164 stored; opt-in stays explicit if they hadn't opted out
          await db.query(
            `UPDATE candidates
             SET whatsapp_e164 = COALESCE(whatsapp_e164, $2)
             WHERE id = $1`,
            [cand.id, fromE164]
          );
        }

        // Notify assigned recruiter via existing alerts table (requires application_id NOT NULL)
        const ownerUserId =
          appRow?.assigned_recruiter_user_id ?? appRow?.created_by_user_id ?? cand.created_by_user_id;
        if (appRow?.id && ownerUserId) {
          const preview = bodyText.length > 90 ? `${bodyText.slice(0, 87)}...` : bodyText;
          const alertMsg = `WhatsApp reply from ${cand.full_name || "Candidate"}: "${preview}"`;
          await db
            .query(
              `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
               VALUES ($1, $2, 'whatsapp_reply', $3, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
               ON CONFLICT (user_id, application_id, type)
               DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
              [ownerUserId, appRow.id, alertMsg]
            )
            .catch(() => undefined);
        }
      }
    }
  }

  // Opportunistic webhook event retention key cleanup (older than 30 days)
  if (statusesProcessed > 0 || messagesProcessed > 0) {
    const cleanupKey = crypto.randomInt(0, 50);
    if (cleanupKey === 0) {
      await db
        .query(`DELETE FROM whatsapp_webhook_events WHERE received_at < NOW() - INTERVAL '30 days'`)
        .catch(() => undefined);
    }
  }

  return { statusesProcessed, messagesProcessed, optOuts };
}
