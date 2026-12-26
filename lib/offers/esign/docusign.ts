import { createHmac, timingSafeEqual } from "crypto";
import type {
  EsignCreateEnvelopeInput,
  EsignCreateEnvelopeResult,
  EsignWebhookParsedEvent,
} from "@/lib/offers/esign/types";

const DEFAULT_DOCUSIGN_BASE_URL = "https://demo.docusign.net/restapi";

export function getDocuSignConfig() {
  return {
    baseUrl: (process.env.DOCUSIGN_BASE_URL || DEFAULT_DOCUSIGN_BASE_URL).trim().replace(/\/+$/, ""),
    accountId: (process.env.DOCUSIGN_ACCOUNT_ID || "").trim(),
    accessToken: (process.env.DOCUSIGN_ACCESS_TOKEN || "").trim(),
    webhookSecret: (process.env.DOCUSIGN_WEBHOOK_SECRET || "").trim(),
  };
}

export function isDocuSignConfigured(cfg = getDocuSignConfig()): boolean {
  return Boolean(cfg.accountId && cfg.accessToken);
}

export function verifyDocuSignWebhookSignature(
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

export function parseDocuSignWebhook(payload: Record<string, unknown>): EsignWebhookParsedEvent | null {
  const data = (payload.data || {}) as Record<string, unknown>;
  const envelopeId = String(data.envelopeId || payload.envelopeId || "").trim();
  if (!envelopeId) return null;

  const eventType = String(payload.event || payload.status || "unknown").trim().toLowerCase();
  const externalEventId = String(
    payload.eventId || payload.generatedDateTime || `${envelopeId}:${eventType}`
  ).trim();

  let mappedStatus: EsignWebhookParsedEvent["mappedStatus"] = null;
  if (eventType.includes("recipient-viewed") || eventType.includes("viewed")) mappedStatus = "viewed";
  else if (eventType.includes("envelope-completed") || eventType.includes("completed") || eventType.includes("signed")) mappedStatus = "signed";
  else if (eventType.includes("declined")) mappedStatus = "declined";
  else if (eventType.includes("voided")) mappedStatus = "withdrawn";
  else if (eventType.includes("expired")) mappedStatus = "expired";

  const summary = (data.envelopeSummary || {}) as Record<string, unknown>;
  return {
    externalEventId: externalEventId.slice(0, 180),
    envelopeId,
    eventType,
    mappedStatus,
    signerName: typeof data.signerName === "string" ? data.signerName : null,
    reason: typeof summary.voidedReason === "string" ? summary.voidedReason : null,
  };
}

export async function sendViaDocuSign(
  input: EsignCreateEnvelopeInput,
  fetchImpl: typeof fetch = fetch
): Promise<EsignCreateEnvelopeResult> {
  const cfg = getDocuSignConfig();
  if (!isDocuSignConfigured(cfg)) {
    return {
      provider: "docusign",
      envelopeId: "",
      status: "error",
      signingUrl: null,
      error: "DocuSign is not configured. Set DOCUSIGN_ACCOUNT_ID and DOCUSIGN_ACCESS_TOKEN.",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const body = {
      emailSubject: input.subject.slice(0, 100),
      status: "sent",
      documents: [
        {
          documentBase64: input.pdfBuffer.toString("base64"),
          name: input.filename || `${input.offerRef}.pdf`,
          fileExtension: "pdf",
          documentId: "1",
        },
      ],
      recipients: {
        signers: [
          {
            email: input.candidateEmail,
            name: input.candidateName,
            recipientId: "1",
            routingOrder: "1",
          },
        ],
      },
    };

    const res = await fetchImpl(`${cfg.baseUrl}/v2.1/accounts/${encodeURIComponent(cfg.accountId)}/envelopes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => ({}))) as { envelopeId?: string; message?: string };
    if (!res.ok || !json.envelopeId) {
      return {
        provider: "docusign",
        envelopeId: "",
        status: "error",
        signingUrl: null,
        error: json.message || `DocuSign envelope failed (${res.status})`,
      };
    }
    return {
      provider: "docusign",
      envelopeId: String(json.envelopeId),
      status: "sent",
      signingUrl: null,
    };
  } catch (err) {
    return {
      provider: "docusign",
      envelopeId: "",
      status: "error",
      signingUrl: null,
      error: err instanceof Error ? err.message : "DocuSign request error",
    };
  } finally {
    clearTimeout(timer);
  }
}
