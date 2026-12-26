import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { writeAuditLog } from "@/lib/auditLog";
import {
  getZohoSignConfig,
  parseZohoSignWebhook,
  verifyZohoSignWebhookSignature,
} from "@/lib/offers/esign/zohoSign";
import {
  getDocuSignConfig,
  parseDocuSignWebhook,
  verifyDocuSignWebhookSignature,
} from "@/lib/offers/esign/docusign";
import { canApplyEsignStatus } from "@/lib/offers/transitions";
import type { EsignWebhookParsedEvent } from "@/lib/offers/esign/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BYTES = 1_000_000;
const NO_STORE = { "Cache-Control": "private, no-store" };

function normalizeProvider(raw: string): "zoho_sign" | "docusign" | null {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "zoho-sign" || v === "zoho_sign" || v === "zoho") return "zoho_sign";
  if (v === "docusign") return "docusign";
  return null;
}

export async function POST(
  request: Request,
  context: { params: { provider: string } }
) {
  const provider = normalizeProvider(context.params.provider);
  if (!provider) {
    return NextResponse.json({ error: "Unsupported e-sign provider" }, { status: 404, headers: NO_STORE });
  }

  const ip = getClientIp(request);
  const rate = checkSlidingRateLimit(`esign:webhook:${provider}:${ip}`, 180, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Rate limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec), ...NO_STORE } }
    );
  }

  const contentLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413, headers: NO_STORE });
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413, headers: NO_STORE });
  }

  let parsedEvent: EsignWebhookParsedEvent | null = null;
  let payload: Record<string, unknown>;

  if (provider === "zoho_sign") {
    const cfg = getZohoSignConfig();
    if (!cfg.webhookSecret) {
      return NextResponse.json({ error: "Zoho Sign webhook secret not configured" }, { status: 503, headers: NO_STORE });
    }
    const sig = request.headers.get("x-zs-webhook-signature");
    if (!verifyZohoSignWebhookSignature(rawBody, sig, cfg.webhookSecret)) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 401, headers: NO_STORE });
    }
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
    }
    parsedEvent = parseZohoSignWebhook(payload);
  } else {
    const cfg = getDocuSignConfig();
    if (!cfg.webhookSecret) {
      return NextResponse.json({ error: "DocuSign webhook secret not configured" }, { status: 503, headers: NO_STORE });
    }
    const sig = request.headers.get("x-docusign-signature-1");
    if (!verifyDocuSignWebhookSignature(rawBody, sig, cfg.webhookSecret)) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 401, headers: NO_STORE });
    }
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
    }
    parsedEvent = parseDocuSignWebhook(payload);
  }

  if (!parsedEvent) {
    return NextResponse.json({ ok: true, ignored: true }, { status: 200, headers: NO_STORE });
  }

  const client = await pool.connect();
  let nextStatusForAudit: string | null = null;
  let auditOfferId: number | null = null;
  let auditCreatorId: number | null = null;
  try {
    await client.query("BEGIN");
    // Idempotency dedupe INSIDE the same transaction so transient failures never swallow retries
    const dedupe = await client.query(
      `INSERT INTO offer_esign_webhook_events (provider, external_event_id, envelope_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (provider, external_event_id) DO NOTHING
       RETURNING id`,
      [provider, parsedEvent.externalEventId, parsedEvent.envelopeId, parsedEvent.eventType, JSON.stringify(payload)]
    );
    if (dedupe.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ ok: true, duplicate: true }, { status: 200, headers: NO_STORE });
    }

    const offerRes = await client.query(
      `SELECT id, status, application_id, candidate_id, created_by_user_id, designation
       FROM offers
       WHERE esign_provider = $1 AND esign_envelope_id = $2
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [provider, parsedEvent.envelopeId]
    );
    const offer = offerRes.rows[0] as
      | {
          id: number;
          status: string;
          application_id: number;
          candidate_id: number;
          created_by_user_id: number | null;
          designation: string;
        }
      | undefined;

    if (!offer) {
      await client.query("COMMIT");
      return NextResponse.json({ ok: true, matched: false }, { status: 200, headers: NO_STORE });
    }

    await client.query(
      `INSERT INTO offer_events (offer_id, event_type, actor_label, message, metadata)
       VALUES ($1, 'webhook_received', $2, $3, $4::jsonb)`,
      [
        offer.id,
        provider === "zoho_sign" ? "Zoho Sign" : "DocuSign",
        `Webhook event: ${parsedEvent.eventType}`,
        JSON.stringify({ envelope_id: parsedEvent.envelopeId, mapped_status: parsedEvent.mappedStatus }),
      ]
    );

    if (parsedEvent.mappedStatus && canApplyEsignStatus(offer.status, parsedEvent.mappedStatus)) {
      const next = parsedEvent.mappedStatus;
      await client.query(
        `UPDATE offers
         SET status = $2,
             esign_status = $3,
             viewed_at = CASE WHEN $2 = 'viewed' AND viewed_at IS NULL THEN NOW() ELSE viewed_at END,
             signed_at = CASE WHEN $2 = 'signed' AND signed_at IS NULL THEN NOW() ELSE signed_at END,
             signed_by_name = CASE WHEN $2 = 'signed' AND $4::text IS NOT NULL THEN $4::text ELSE signed_by_name END,
             declined_reason = CASE WHEN $2 IN ('declined', 'withdrawn') AND $5::text IS NOT NULL THEN $5::text ELSE declined_reason END,
             withdrawn_at = CASE WHEN $2 = 'withdrawn' AND withdrawn_at IS NULL THEN NOW() ELSE withdrawn_at END,
             updated_at = NOW()
         WHERE id = $1`,
        [offer.id, next, parsedEvent.eventType, parsedEvent.signerName || null, parsedEvent.reason || null]
      );

      if (offer.created_by_user_id && ["signed", "declined", "expired"].includes(next)) {
        await client.query(
          `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
           VALUES ($1, $2, $3, $4, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
           ON CONFLICT (user_id, application_id, type)
           DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
          [
            offer.created_by_user_id,
            offer.application_id,
            `offer_${next}`,
            `Offer for ${offer.designation} was ${next} via ${provider === "zoho_sign" ? "Zoho Sign" : "DocuSign"}.`,
          ]
        ).catch(() => {});
      }

      nextStatusForAudit = next;
      auditOfferId = Number(offer.id);
      auditCreatorId = offer.created_by_user_id;
    }

    await client.query("COMMIT");

    if (nextStatusForAudit && auditOfferId != null) {
      await writeAuditLog({
        actorUserId: auditCreatorId,
        action: `offer.esign_${nextStatusForAudit}`,
        metadata: {
          offer_id: auditOfferId,
          provider,
          envelope_id: parsedEvent.envelopeId,
        },
      });
    }

    return NextResponse.json({ ok: true, matched: true, status: parsedEvent.mappedStatus }, { status: 200, headers: NO_STORE });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("POST /api/webhooks/esign error", err);
    return NextResponse.json({ error: "Webhook processing error" }, { status: 500, headers: NO_STORE });
  } finally {
    client.release();
  }
}
