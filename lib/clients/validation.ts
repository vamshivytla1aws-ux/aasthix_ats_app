import { parsePositiveInt, sanitizeHttpUrl } from "@/lib/security";

export const CLIENT_STATUSES = ["Active", "Inactive"] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export const PLACEMENT_FEE_MAX_INR = 10_000_000_000;
export const MAX_CONTACTS_PER_CLIENT = 50;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type AgreementStatus = "unknown" | "expired" | "critical" | "warning" | "active";

export type ValidatedClientContact = {
  id: number | null;
  name: string;
  email: string | null;
  phone: string | null;
  designation: string | null;
};

export type NormalizedClientFields = {
  name?: string;
  industry?: string | null;
  service_type?: string | null;
  website?: string | null;
  address?: string | null;
  commercials?: string | null;
  invoice_days?: string | null;
  invoice_agreement?: boolean;
  agreement_enabled?: boolean;
  status?: ClientStatus;
  remarks?: string | null;
  agreement_start_date?: string | null;
  agreement_end_date?: string | null;
  renewal_notice_days?: number;
  contacts?: ValidatedClientContact[];
};

export type ExistingClientDates = {
  agreement_enabled: boolean;
  agreement_start_date: string | null;
  agreement_end_date: string | null;
};

function trimOrNull(raw: unknown, maxLen: number): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

export function validateIsoDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const value = String(raw).trim();
  if (!value) return null;
  const m = ISO_DATE_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return value;
}

export function computeAgreementStatus(
  enabled: boolean | null | undefined,
  endDate: string | null | undefined,
  noticeDays: number | null | undefined,
  todayIso: string
): { agreement_status: AgreementStatus; agreement_days_left: number | null } {
  const validEnd = enabled ? validateIsoDate(endDate) : null;
  const validToday = validateIsoDate(todayIso);
  if (!validEnd || !validToday) {
    return { agreement_status: "unknown", agreement_days_left: null };
  }
  const daysLeft = Math.round((Date.parse(`${validEnd}T00:00:00Z`) - Date.parse(`${validToday}T00:00:00Z`)) / 86_400_000);
  const notice = Number.isFinite(Number(noticeDays)) ? Math.min(365, Math.max(1, Math.trunc(Number(noticeDays)))) : 30;
  const agreement_status: AgreementStatus =
    daysLeft < 0
      ? "expired"
      : daysLeft <= Math.min(7, notice)
        ? "critical"
        : daysLeft <= notice
          ? "warning"
          : "active";
  return { agreement_status, agreement_days_left: daysLeft };
}

export function normalizeClientStatus(raw: unknown): ClientStatus | null {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "active") return "Active";
  if (value === "inactive") return "Inactive";
  return null;
}

export function validateClientPayload(
  rawBody: unknown,
  mode: "create" | "update",
  existing?: ExistingClientDates
): { ok: true; data: NormalizedClientFields } | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, error: "Invalid request payload." };
  }
  const body = rawBody as Record<string, unknown>;
  const data: NormalizedClientFields = {};

  if (mode === "create" || "name" in body) {
    const nm = String(body.name ?? "").trim();
    if (!nm) return { ok: false, error: "Client name is required." };
    if (nm.length > 200) return { ok: false, error: "Client name must be 200 characters or fewer." };
    data.name = nm;
  }

  if (mode === "create" || "industry" in body) {
    data.industry = trimOrNull(body.industry, 120);
  }
  if (mode === "create" || "service_type" in body) {
    data.service_type = trimOrNull(body.service_type, 120);
  }
  if (mode === "create" || "address" in body) {
    data.address = trimOrNull(body.address, 500);
  }
  if (mode === "create" || "commercials" in body) {
    data.commercials = trimOrNull(body.commercials, 1000);
  }
  if (mode === "create" || "remarks" in body) {
    data.remarks = trimOrNull(body.remarks, 2000);
  }

  if (mode === "create" || "website" in body) {
    const rawSite = String(body.website ?? "").trim();
    if (!rawSite) {
      data.website = null;
    } else {
      const safe = sanitizeHttpUrl(rawSite);
      if (!safe) {
        return { ok: false, error: "Website must be a valid http:// or https:// URL." };
      }
      data.website = safe.slice(0, 500);
    }
  }

  if (mode === "create" || "status" in body) {
    const rawStatus = body.status === undefined || body.status === null || String(body.status).trim() === ""
      ? "Active"
      : body.status;
    const normalized = normalizeClientStatus(rawStatus);
    if (!normalized) {
      return { ok: false, error: "Status must be Active or Inactive." };
    }
    data.status = normalized;
  }

  if (mode === "create" || "invoice_days" in body) {
    const rawInv = body.invoice_days;
    if (rawInv === null || rawInv === undefined || String(rawInv).trim() === "") {
      data.invoice_days = null;
    } else {
      const num = Number(rawInv);
      if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 365) {
        return { ok: false, error: "invoice_days must be a whole number between 0 and 365." };
      }
      data.invoice_days = String(num);
    }
  }

  if (mode === "create" || "invoice_agreement" in body) {
    data.invoice_agreement = Boolean(body.invoice_agreement);
  }

  if (mode === "create") {
    data.agreement_enabled =
      typeof body.agreement_enabled === "boolean"
        ? body.agreement_enabled
        : Boolean(body.invoice_agreement);
  } else if (typeof body.agreement_enabled === "boolean") {
    data.agreement_enabled = body.agreement_enabled;
  } else if (typeof body.invoice_agreement === "boolean") {
    data.agreement_enabled = body.invoice_agreement;
  }

  const hasStart = "agreement_start_date" in body;
  const hasEnd = "agreement_end_date" in body;
  let nextStart: string | null = existing?.agreement_start_date ?? null;
  let nextEnd: string | null = existing?.agreement_end_date ?? null;

  if (hasStart) {
    const rawStart = body.agreement_start_date;
    if (rawStart === null || rawStart === undefined || String(rawStart).trim() === "") {
      nextStart = null;
    } else {
      const valid = validateIsoDate(rawStart);
      if (!valid) return { ok: false, error: "agreement_start_date must be a valid YYYY-MM-DD date." };
      nextStart = valid;
    }
    data.agreement_start_date = nextStart;
  }
  if (hasEnd) {
    const rawEnd = body.agreement_end_date;
    if (rawEnd === null || rawEnd === undefined || String(rawEnd).trim() === "") {
      nextEnd = null;
    } else {
      const valid = validateIsoDate(rawEnd);
      if (!valid) return { ok: false, error: "agreement_end_date must be a valid YYYY-MM-DD date." };
      nextEnd = valid;
    }
    data.agreement_end_date = nextEnd;
  }

  const effectiveEnabled =
    typeof data.agreement_enabled === "boolean"
      ? data.agreement_enabled
      : Boolean(existing?.agreement_enabled);

  if (effectiveEnabled) {
    if (!nextStart || !nextEnd) {
      return {
        ok: false,
        error: "agreement_start_date and agreement_end_date are required when agreement is enabled.",
      };
    }
    if (nextEnd < nextStart) {
      return {
        ok: false,
        error: "agreement_end_date must be on or after agreement_start_date.",
      };
    }
  } else if (data.agreement_enabled === false || mode === "create") {
    data.agreement_start_date = null;
    data.agreement_end_date = null;
  }

  if (mode === "create" || "renewal_notice_days" in body) {
    const rawNotice = body.renewal_notice_days;
    if (rawNotice === null || rawNotice === undefined || String(rawNotice).trim() === "") {
      data.renewal_notice_days = 30;
    } else {
      const num = Number(rawNotice);
      if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1 || num > 365) {
        return { ok: false, error: "renewal_notice_days must be a whole number between 1 and 365." };
      }
      data.renewal_notice_days = num;
    }
  }

  if ("contacts" in body) {
    if (!Array.isArray(body.contacts)) {
      return { ok: false, error: "contacts must be an array." };
    }
    if (body.contacts.length > MAX_CONTACTS_PER_CLIENT) {
      return { ok: false, error: `Maximum ${MAX_CONTACTS_PER_CLIENT} SPOC contacts allowed.` };
    }
    const cleanContacts: ValidatedClientContact[] = [];
    for (let i = 0; i < body.contacts.length; i++) {
      const raw = body.contacts[i];
      if (!raw || typeof raw !== "object") continue;
      const c = raw as Record<string, unknown>;
      const nm = trimOrNull(c.name, 120);
      const email = trimOrNull(c.email, 200);
      const phone = trimOrNull(c.phone, 40);
      const designation = trimOrNull(c.designation, 120);
      if (!nm && !email && !phone && !designation) continue;
      if (!nm) {
        return { ok: false, error: `SPOC contact #${i + 1} requires a name.` };
      }
      if (email && !EMAIL_RE.test(email)) {
        return { ok: false, error: `SPOC contact "${nm}" has an invalid email address.` };
      }
      cleanContacts.push({
        id: parsePositiveInt(c.id),
        name: nm,
        email,
        phone,
        designation,
      });
    }
    data.contacts = cleanContacts;
  }

  return { ok: true, data };
}

export function isOpenJobStatus(status: string | null | undefined): boolean {
  const s = String(status || "open").trim().toLowerCase();
  return !["closed", "cancelled", "canceled", "filled", "archived", "rejected"].includes(s);
}

export function isPortalActiveJobSql(alias: string): string {
  return `lower(COALESCE(${alias}.status, 'open')) NOT IN ('closed', 'cancelled', 'canceled', 'filled', 'archived', 'draft', 'rejected')`;
}

export function isPortalActiveStageSql(alias: string): string {
  return `lower(COALESCE(${alias}.stage, '')) IN ('applied', 'screening', 'interview', 'selected', 'shortlisted', 'offer', 'offered')`;
}
