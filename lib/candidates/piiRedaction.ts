export const MAX_RESUME_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_RESUME_EXTENSIONS = new Set([".pdf", ".doc", ".docx"]);
const ALLOWED_RESUME_MIME_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/octet-stream",
]);

export function validateResumeFile(file: File | null | undefined): { ok: true } | { ok: false; error: string } {
  if (!file) {
    return { ok: false, error: "Resume file is required." };
  }
  const name = String(file.name || "").trim().toLowerCase();
  const dotIdx = name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? name.slice(dotIdx) : "";
  if (!ALLOWED_RESUME_EXTENSIONS.has(ext)) {
    return { ok: false, error: "Only PDF, DOC, and DOCX resume files are allowed." };
  }
  const mime = String(file.type || "").trim().toLowerCase();
  if (mime && !ALLOWED_RESUME_MIME_TYPES.has(mime)) {
    return { ok: false, error: `Unsupported resume MIME type: ${mime}.` };
  }
  if (file.size <= 0) {
    return { ok: false, error: "Resume file is empty." };
  }
  if (file.size > MAX_RESUME_FILE_BYTES) {
    return { ok: false, error: "Resume file exceeds the 10 MB size limit." };
  }
  return { ok: true };
}

export function parseOptionalNonNegativeSalary(
  raw: unknown,
  fieldLabel = "salary"
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw === "string") {
    const trimmed = raw.trim().replace(/,/g, "");
    if (!trimmed) return { ok: true, value: null };
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) {
      return { ok: false, error: `${fieldLabel} must be a non-negative number.` };
    }
    return { ok: true, value: n };
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) {
      return { ok: false, error: `${fieldLabel} must be a non-negative number.` };
    }
    return { ok: true, value: raw };
  }
  return { ok: false, error: `${fieldLabel} must be a non-negative number.` };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strip candidate PII from resume text before sending to an external LLM.
 * Removes emails, phone numbers, URLs, DOB lines, street/PIN address lines,
 * and known candidate identity tokens (full name, email, phone).
 */
export function redactResumePiiForAi(
  rawText: string,
  known?: { fullName?: string | null; email?: string | null; phone?: string | null }
): string {
  let text = String(rawText || "");
  if (!text) return "";

  // Exact known identifiers first (strongest guarantee).
  if (known?.email && known.email.trim().length > 2) {
    text = text.replace(new RegExp(escapeRegExp(known.email.trim()), "gi"), "[REDACTED_EMAIL]");
  }
  if (known?.phone && known.phone.replace(/\D/g, "").length >= 6) {
    const digits = known.phone.replace(/\D/g, "");
    const flexPattern = digits.split("").join("[\\s().-]*");
    text = text.replace(new RegExp(flexPattern, "g"), "[REDACTED_PHONE]");
  }
  if (known?.fullName && known.fullName.trim().length >= 2) {
    const trimmed = known.fullName.trim();
    text = text.replace(new RegExp(escapeRegExp(trimmed), "gi"), "[CANDIDATE]");
    const tokens = trimmed
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    for (const token of tokens) {
      text = text.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, "gi"), "[CANDIDATE]");
    }
  }

  // Emails (skip scan when no '@' present and bound token lengths to prevent O(n^2) ReDoS)
  if (text.includes("@")) {
    text = text.replace(/[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi, "[REDACTED_EMAIL]");
  }

  // URLs & social handles (LinkedIn, GitHub, portfolios)
  text = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[REDACTED_URL]");
  text = text.replace(/\b(?:linkedin|github|gitlab|twitter|x)\.com\/\S+/gi, "[REDACTED_URL]");

  // Phone numbers (international/Indian/standard 10-14 digit formats)
  text = text.replace(
    /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)[\s.-]?)?\d{3,5}[\s.-]?\d{3,5}(?:[\s.-]?\d{2,4})?(?=\D|$)/g,
    (match) => {
      const digitCount = match.replace(/\D/g, "").length;
      return digitCount >= 8 && digitCount <= 15 ? "[REDACTED_PHONE]" : match;
    }
  );

  // Date of Birth / Personal identity lines
  text = text.replace(
    /^\s*(?:d\.?o\.?b\.?|date\s+of\s+birth|birth\s*date|passport\s*(?:no|number)?|pan\s*(?:no|number)?|aadhaa?r\s*(?:no|number)?|father'?s?\s+name|marital\s+status|gender|nationality)\s*[:\-].*$/gim,
    "[REDACTED_PERSONAL]"
  );

  // Labeled street / PIN address lines
  text = text.replace(
    /^\s*(?:permanent\s+address|current\s+address|residential\s+address|mailing\s+address|address|residence|location)\s*[:\-].*$/gim,
    "[REDACTED_ADDRESS]"
  );

  // Standalone 6-digit Indian PIN codes preceded by punctuation/space near comma/word
  text = text.replace(/\b[1-9]\d{5}\b/g, "[REDACTED_PIN]");

  return text;
}
