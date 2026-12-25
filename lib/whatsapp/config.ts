export type WhatsAppRuntimeConfig = {
  enabled: boolean;
  apiVersion: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  defaultCountryCode: string;
};

const DEFAULT_API_VERSION = "v21.0";
const DEFAULT_COUNTRY_CODE = "+91";

export function getWhatsAppConfig(): WhatsAppRuntimeConfig {
  const rawCc = (process.env.WHATSAPP_DEFAULT_COUNTRY_CODE || DEFAULT_COUNTRY_CODE).trim();
  const normalizedCc = rawCc.startsWith("+") ? rawCc : `+${rawCc.replace(/\D/g, "")}`;
  return {
    enabled: process.env.WHATSAPP_ENABLED === "true",
    apiVersion: (process.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION).trim(),
    phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim(),
    businessAccountId: (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "").trim(),
    accessToken: (process.env.WHATSAPP_ACCESS_TOKEN || "").trim(),
    appSecret: (process.env.WHATSAPP_APP_SECRET || "").trim(),
    verifyToken: (process.env.WHATSAPP_VERIFY_TOKEN || "").trim(),
    defaultCountryCode: /^\+\d{1,3}$/.test(normalizedCc) ? normalizedCc : DEFAULT_COUNTRY_CODE,
  };
}

export function isWhatsAppConfigured(cfg: WhatsAppRuntimeConfig = getWhatsAppConfig()): boolean {
  return Boolean(cfg.phoneNumberId && cfg.accessToken);
}

export function isWhatsAppEnabled(cfg: WhatsAppRuntimeConfig = getWhatsAppConfig()): boolean {
  return cfg.enabled && isWhatsAppConfigured(cfg);
}

/**
 * Normalize a raw phone number to strict E.164 format.
 * Bare 10-digit numbers default to `+91` (India). Numbers starting with `+` or `00`
 * preserve their country code.
 */
export function normalizePhoneToE164(
  raw: string | null | undefined,
  defaultCountryCode = DEFAULT_COUNTRY_CODE
): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;

  const cleanCc = defaultCountryCode.replace(/\D/g, "") || "91";
  const hasPlus = trimmed.startsWith("+");
  const hasDoubleZero = trimmed.startsWith("00");
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;

  if (hasPlus) {
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  }

  if (hasDoubleZero) {
    digits = digits.slice(2);
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  }

  // Leading single trunk zero on Indian mobile numbers (e.g. 09876543210)
  if (digits.length === 11 && digits.startsWith("0") && cleanCc === "91") {
    digits = digits.slice(1);
  }

  // Bare 10-digit local number -> prepend default country code (+91)
  if (digits.length === 10) {
    return `+${cleanCc}${digits}`;
  }

  // Already includes country code (e.g. 919876543210)
  if (digits.length === 10 + cleanCc.length && digits.startsWith(cleanCc)) {
    return `+${digits}`;
  }

  if (digits.length >= 11 && digits.length <= 15) {
    return `+${digits}`;
  }

  return null;
}

/** Convert E.164 (`+919876543210`) to Meta Graph API `to` format (`919876543210`). */
export function toMetaRecipientDigits(e164: string): string {
  return e164.replace(/\D/g, "");
}

/** Return trailing 10 digits for fallback matching against unnormalized DB phone strings. */
export function extractLast10Digits(raw: string | null | undefined): string | null {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.slice(-10);
}
