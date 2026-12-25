import { NextResponse } from "next/server";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { getWhatsAppConfig } from "@/lib/whatsapp/config";
import {
  verifyWhatsAppChallengeToken,
  verifyWhatsAppWebhookSignature,
} from "@/lib/whatsapp/client";
import { handleIncomingWhatsAppWebhook } from "@/lib/whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BYTES = 1_000_000;
const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * Meta webhook verification handshake.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge") || "";
  const cfg = getWhatsAppConfig();

  if (mode === "subscribe" && verifyWhatsAppChallengeToken(token, cfg.verifyToken)) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE },
    });
  }
  return NextResponse.json({ error: "Verification failed" }, { status: 403, headers: NO_STORE });
}

/**
 * Meta webhook receiver (HMAC-SHA256 verified via X-Hub-Signature-256).
 */
export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rate = checkSlidingRateLimit(`wa:webhook:${ip}`, 180, 60_000);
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

  const cfg = getWhatsAppConfig();
  if (!cfg.appSecret) {
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 503, headers: NO_STORE });
  }

  const sig = request.headers.get("x-hub-signature-256");
  if (!verifyWhatsAppWebhookSignature(rawBody, sig, cfg.appSecret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401, headers: NO_STORE });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  try {
    const result = await handleIncomingWhatsAppWebhook(payload as Parameters<typeof handleIncomingWhatsAppWebhook>[0]);
    return NextResponse.json({ ok: true, ...result }, { status: 200, headers: NO_STORE });
  } catch (err) {
    console.error("POST /api/webhooks/whatsapp error", err);
    return NextResponse.json({ error: "Webhook processing error" }, { status: 500, headers: NO_STORE });
  }
}
