import { createHash, randomBytes } from "crypto";
import type {
  EsignCreateEnvelopeInput,
  EsignCreateEnvelopeResult,
  EsignProviderId,
  EsignRuntimeStatus,
} from "@/lib/offers/esign/types";
import { getZohoSignConfig, isZohoSignConfigured, sendViaZohoSign } from "@/lib/offers/esign/zohoSign";
import { getDocuSignConfig, isDocuSignConfigured, sendViaDocuSign } from "@/lib/offers/esign/docusign";

export function normalizeEsignProvider(raw: unknown): EsignProviderId {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "zoho_sign" || v === "zoho") return "zoho_sign";
  if (v === "docusign") return "docusign";
  return "built_in";
}

export function getDefaultEsignProvider(): EsignProviderId {
  const configured = normalizeEsignProvider(process.env.ESIGN_PROVIDER);
  if (configured === "zoho_sign" && isZohoSignConfigured()) return "zoho_sign";
  if (configured === "docusign" && isDocuSignConfigured()) return "docusign";
  return "built_in";
}

export function getEsignRuntimeStatus(): EsignRuntimeStatus {
  const zoho = getZohoSignConfig();
  const ds = getDocuSignConfig();
  return {
    defaultProvider: getDefaultEsignProvider(),
    providers: {
      built_in: { configured: true, label: "Built-in E-Signature (Secure Link)" },
      zoho_sign: {
        configured: isZohoSignConfigured(zoho),
        baseUrl: zoho.baseUrl,
        webhookConfigured: Boolean(zoho.webhookSecret),
        label: "Zoho Sign",
      },
      docusign: {
        configured: isDocuSignConfigured(ds),
        baseUrl: ds.baseUrl,
        webhookConfigured: Boolean(ds.webhookSecret),
        label: "DocuSign",
      },
    },
  };
}

export function createOfferSigningToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashOfferSigningToken(token) };
}

export function hashOfferSigningToken(token: string): string {
  return createHash("sha256").update(String(token || "").trim()).digest("hex");
}

export async function dispatchOfferToEsign(
  provider: EsignProviderId,
  input: EsignCreateEnvelopeInput,
  fetchImpl: typeof fetch = fetch
): Promise<EsignCreateEnvelopeResult> {
  if (provider === "zoho_sign") return sendViaZohoSign(input, fetchImpl);
  if (provider === "docusign") return sendViaDocuSign(input, fetchImpl);
  return {
    provider: "built_in",
    envelopeId: `builtin-${input.offerId}`,
    status: "sent",
    signingUrl: input.signingUrl || null,
  };
}
