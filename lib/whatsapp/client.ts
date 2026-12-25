import crypto from "node:crypto";
import { getWhatsAppConfig, toMetaRecipientDigits, type WhatsAppRuntimeConfig } from "@/lib/whatsapp/config";

const META_GRAPH_HOST = "https://graph.facebook.com";
const REQUEST_TIMEOUT_MS = 10_000;

export type MetaSendResult =
  | { ok: true; messageId: string; status: "sent" }
  | { ok: false; errorCode: string; errorMessage: string };

/**
 * Constant-time verification of Meta's `X-Hub-Signature-256` webhook header.
 */
export function verifyWhatsAppWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  appSecret: string
): boolean {
  if (!appSecret || !signatureHeader) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith("sha256=")) return false;
  const providedHex = trimmed.slice("sha256=".length).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) return false;

  const expectedHex = crypto
    .createHmac("sha256", appSecret)
    .update(rawBody)
    .digest("hex")
    .toLowerCase();

  const a = Buffer.from(providedHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Constant-time verification of `hub.verify_token` during Meta GET handshake. */
export function verifyWhatsAppChallengeToken(
  provided: string | null | undefined,
  expected: string
): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function postMetaMessage(
  payload: Record<string, unknown>,
  cfg: WhatsAppRuntimeConfig = getWhatsAppConfig()
): Promise<MetaSendResult> {
  if (!cfg.phoneNumberId || !cfg.accessToken) {
    return {
      ok: false,
      errorCode: "NOT_CONFIGURED",
      errorMessage: "WhatsApp Cloud API credentials are not configured.",
    };
  }

  const endpoint = `${META_GRAPH_HOST}/${encodeURIComponent(cfg.apiVersion)}/${encodeURIComponent(
    cfg.phoneNumberId
  )}/messages`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const json = (await res.json().catch(() => null)) as {
      messages?: Array<{ id?: string }>;
      error?: { code?: number | string; message?: string; error_user_msg?: string };
    } | null;

    if (!res.ok) {
      return {
        ok: false,
        errorCode: String(json?.error?.code ?? res.status),
        errorMessage: String(
          json?.error?.error_user_msg || json?.error?.message || `Meta API HTTP ${res.status}`
        ).slice(0, 300),
      };
    }

    const messageId = String(json?.messages?.[0]?.id || "").trim();
    if (!messageId) {
      return {
        ok: false,
        errorCode: "EMPTY_MESSAGE_ID",
        errorMessage: "Meta API returned success without a message id.",
      };
    }

    return { ok: true, messageId, status: "sent" };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.name === "TimeoutError" || err.name === "AbortError"
          ? "Meta API request timed out."
          : err.message
        : "Meta API request failed.";
    return {
      ok: false,
      errorCode: "NETWORK_ERROR",
      errorMessage: message.slice(0, 300),
    };
  }
}

export async function sendWhatsAppTemplateMessage(params: {
  toE164: string;
  templateName: string;
  languageCode?: string;
  bodyParams: string[];
  config?: WhatsAppRuntimeConfig;
}): Promise<MetaSendResult> {
  const parameters = params.bodyParams.map((val) => ({
    type: "text",
    text: String(val ?? "").replace(/\s+/g, " ").trim().slice(0, 1024) || "-",
  }));

  const payload: Record<string, unknown> = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: toMetaRecipientDigits(params.toE164),
    type: "template",
    template: {
      name: params.templateName,
      language: { code: params.languageCode || "en" },
      ...(parameters.length > 0
        ? {
            components: [
              {
                type: "body",
                parameters,
              },
            ],
          }
        : {}),
    },
  };

  return postMetaMessage(payload, params.config);
}

export async function sendWhatsAppTextMessage(params: {
  toE164: string;
  body: string;
  config?: WhatsAppRuntimeConfig;
}): Promise<MetaSendResult> {
  const text = String(params.body || "").trim().slice(0, 4096);
  if (!text) {
    return { ok: false, errorCode: "EMPTY_BODY", errorMessage: "Message body cannot be empty." };
  }

  return postMetaMessage(
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: toMetaRecipientDigits(params.toE164),
      type: "text",
      text: { preview_url: false, body: text },
    },
    params.config
  );
}
