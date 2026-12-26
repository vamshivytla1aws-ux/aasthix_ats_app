import { createHmac, timingSafeEqual } from "crypto";
import type {
  EsignCreateEnvelopeInput,
  EsignCreateEnvelopeResult,
  EsignWebhookParsedEvent,
} from "@/lib/offers/esign/types";

const DEFAULT_ZOHO_SIGN_URL = "https://sign.zoho.in";
const DEFAULT_ZOHO_ACCOUNTS_URL = "https://accounts.zoho.in";

export function getZohoSignConfig() {
  return {
    baseUrl: (process.env.ZOHO_SIGN_BASE_URL || DEFAULT_ZOHO_SIGN_URL).trim().replace(/\/+$/, ""),
    accountsUrl: (process.env.ZOHO_SIGN_ACCOUNTS_URL || DEFAULT_ZOHO_ACCOUNTS_URL).trim().replace(/\/+$/, ""),
    clientId: (process.env.ZOHO_SIGN_CLIENT_ID || "").trim(),
    clientSecret: (process.env.ZOHO_SIGN_CLIENT_SECRET || "").trim(),
    refreshToken: (process.env.ZOHO_SIGN_REFRESH_TOKEN || "").trim(),
    webhookSecret: (process.env.ZOHO_SIGN_WEBHOOK_SECRET || "").trim(),
  };
}

export function isZohoSignConfigured(cfg = getZohoSignConfig()): boolean {
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.refreshToken);
}

export function verifyZohoSignWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string
): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signatureHeader.trim(), "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function parseZohoSignWebhook(payload: Record<string, unknown>): EsignWebhookParsedEvent | null {
  const requests = (payload.requests || {}) as Record<string, unknown>;
  const notifications = (payload.notifications || {}) as Record<string, unknown>;
  const envelopeId = String(requests.request_id || payload.request_id || "").trim();
  if (!envelopeId) return null;

  const rawType = String(notifications.operation_type || requests.request_status || "unknown").trim().toLowerCase();
  const externalEventId = String(
    notifications.performed_at || `${envelopeId}:${rawType}:${String(notifications.activity || "")}`
  ).trim();

  let mappedStatus: EsignWebhookParsedEvent["mappedStatus"] = null;
  if (rawType.includes("view")) mappedStatus = "viewed";
  else if (rawType.includes("completed") || rawType.includes("signed") || rawType.includes("success")) mappedStatus = "signed";
  else if (rawType.includes("declin") || rawType.includes("reject")) mappedStatus = "declined";
  else if (rawType.includes("expir")) mappedStatus = "expired";
  else if (rawType.includes("recall") || rawType.includes("withdraw") || rawType.includes("cancel")) mappedStatus = "withdrawn";

  return {
    externalEventId: externalEventId.slice(0, 180),
    envelopeId,
    eventType: rawType,
    mappedStatus,
    signerName: typeof notifications.performed_by_name === "string" ? notifications.performed_by_name : null,
    reason: typeof notifications.reason === "string" ? notifications.reason : null,
  };
}

async function fetchZohoAccessToken(cfg: ReturnType<typeof getZohoSignConfig>, fetchImpl: typeof fetch): Promise<string> {
  const params = new URLSearchParams({
    refresh_token: cfg.refreshToken,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: "refresh_token",
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetchImpl(`${cfg.accountsUrl}/oauth/v2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error || `Zoho OAuth token failed (${res.status})`);
    }
    return data.access_token;
  } finally {
    clearTimeout(timer);
  }
}

export async function sendViaZohoSign(
  input: EsignCreateEnvelopeInput,
  fetchImpl: typeof fetch = fetch
): Promise<EsignCreateEnvelopeResult> {
  const cfg = getZohoSignConfig();
  if (!isZohoSignConfigured(cfg)) {
    return {
      provider: "zoho_sign",
      envelopeId: "",
      status: "error",
      signingUrl: null,
      error: "Zoho Sign is not configured. Set ZOHO_SIGN_CLIENT_ID, ZOHO_SIGN_CLIENT_SECRET, and ZOHO_SIGN_REFRESH_TOKEN.",
    };
  }

  try {
    const accessToken = await fetchZohoAccessToken(cfg, fetchImpl);
    const requestData = {
      requests: {
        request_name: input.subject.slice(0, 100),
        is_sequential: true,
        expiration_days: Math.max(1, Math.min(90, input.expiryDays ?? 7)),
        notes: `Offer letter reference ${input.offerRef}`,
        actions: [
          {
            recipient_name: input.candidateName,
            recipient_email: input.candidateEmail,
            action_type: "SIGN",
            signing_order: 0,
            verify_recipient: false,
          },
        ],
      },
    };

    const form = new FormData();
    form.set("data", JSON.stringify(requestData));
    form.set(
      "file",
      new Blob([new Uint8Array(input.pdfBuffer)], { type: "application/pdf" }),
      input.filename || `${input.offerRef}.pdf`
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetchImpl(`${cfg.baseUrl}/api/v1/requests`, {
        method: "POST",
        headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
        body: form,
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        requests?: { request_id?: string; actions?: Array<{ action_id?: string }> };
      };
      const requestId = json.requests?.request_id;
      if (!res.ok || !requestId) {
        return {
          provider: "zoho_sign",
          envelopeId: "",
          status: "error",
          signingUrl: null,
          error: json.message || `Zoho Sign request failed (${res.status})`,
        };
      }
      return {
        provider: "zoho_sign",
        envelopeId: String(requestId),
        status: "sent",
        signingUrl: null,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      provider: "zoho_sign",
      envelopeId: "",
      status: "error",
      signingUrl: null,
      error: err instanceof Error ? err.message : "Zoho Sign request error",
    };
  }
}
