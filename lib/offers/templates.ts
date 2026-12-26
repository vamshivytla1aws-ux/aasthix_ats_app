export type OfferMergeFieldDef = {
  key: string;
  label: string;
  description: string;
  sample: string;
};

export const OFFER_MERGE_FIELDS: readonly OfferMergeFieldDef[] = [
  { key: "offer_ref", label: "Offer Reference", description: "Unique offer identifier (e.g. OFF-2026-0042)", sample: "OFF-2026-0042" },
  { key: "today_date", label: "Issue Date", description: "Date the offer is generated", sample: "26 Dec 2026" },
  { key: "candidate_name", label: "Candidate Name", description: "Candidate full name", sample: "Anchal Khandelwal" },
  { key: "candidate_email", label: "Candidate Email", description: "Candidate email address", sample: "anchal@example.com" },
  { key: "company_name", label: "Company Name", description: "Hiring organization name", sample: "AASTHIX" },
  { key: "job_title", label: "Job Title", description: "ATS job requisition title", sample: "Software Development Engineer II" },
  { key: "designation", label: "Designation", description: "Offered role title", sample: "Software Development Engineer II" },
  { key: "department", label: "Department", description: "Department or business unit", sample: "Engineering" },
  { key: "work_location", label: "Work Location", description: "Office city or Remote", sample: "Hyderabad / Hybrid" },
  { key: "employment_type", label: "Employment Type", description: "Full Time, Contract, Intern, etc.", sample: "Full Time" },
  { key: "currency", label: "Currency", description: "ISO currency code (INR, USD, EUR, GBP)", sample: "INR" },
  { key: "ctc_annual", label: "Annual CTC", description: "Formatted annual total compensation", sample: "₹18,00,000" },
  { key: "ctc_monthly", label: "Monthly CTC", description: "Formatted annual CTC / 12", sample: "₹1,50,000" },
  { key: "fixed_pay", label: "Fixed Pay", description: "Formatted annual fixed component", sample: "₹16,00,000" },
  { key: "variable_pay", label: "Variable Pay", description: "Formatted annual variable component", sample: "₹2,00,000" },
  { key: "joining_bonus", label: "Joining Bonus", description: "One-time joining bonus", sample: "₹1,00,000" },
  { key: "joining_date", label: "Joining Date", description: "Anticipated start date", sample: "01 Feb 2027" },
  { key: "expiry_date", label: "Expiry Date", description: "Last date to accept offer", sample: "02 Jan 2027" },
  { key: "probation_months", label: "Probation (months)", description: "Probation duration in months", sample: "6" },
  { key: "notice_period_days", label: "Notice Period (days)", description: "Notice period in days", sample: "30" },
  { key: "signatory_name", label: "Signatory Name", description: "Authorized company signatory", sample: "Vamshi Vytla" },
  { key: "signatory_title", label: "Signatory Title", description: "Title of authorized signatory", sample: "Head of Talent & Operations" },
] as const;

export const ALLOWED_OFFER_MERGE_KEYS = new Set(OFFER_MERGE_FIELDS.map((f) => f.key));

export type OfferRenderInput = {
  id?: number | string | null;
  candidateName?: string | null;
  candidateEmail?: string | null;
  jobTitle?: string | null;
  companyName?: string | null;
  designation?: string | null;
  department?: string | null;
  workLocation?: string | null;
  employmentType?: string | null;
  currency?: string | null;
  ctcAnnual?: number | string | null;
  fixedPay?: number | string | null;
  variablePay?: number | string | null;
  joiningBonus?: number | string | null;
  joiningDate?: string | null;
  expiryDate?: string | null;
  probationMonths?: number | null;
  noticePeriodDays?: number | null;
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  issueDate?: Date | string | null;
  customFields?: Record<string, string | number | null | undefined>;
};

export function formatOfferCurrency(amount: number | string | null | undefined, currency = "INR"): string {
  const num = Number(amount);
  if (amount == null || amount === "" || !Number.isFinite(num)) return "Not applicable";
  const cur = String(currency || "INR").trim().toUpperCase();
  const locale = cur === "INR" ? "en-IN" : "en-US";
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: cur,
      maximumFractionDigits: 0,
    }).format(num);
  } catch {
    return `${cur} ${Math.round(num).toLocaleString(locale)}`;
  }
}

export function formatOfferDate(value: Date | string | null | undefined): string {
  if (!value) return "To be mutually agreed";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function formatOfferReference(offerId: number | string | null | undefined, issueDate?: Date | string | null): string {
  const d = issueDate ? new Date(issueDate) : new Date();
  const year = Number.isNaN(d.getTime()) ? new Date().getUTCFullYear() : d.getUTCFullYear();
  const num = Number(offerId);
  if (!Number.isFinite(num) || num <= 0) return `OFF-${year}-DRAFT`;
  return `OFF-${year}-${String(Math.trunc(num)).padStart(4, "0")}`;
}

export function buildOfferPdfFilename(
  candidateName: string | null | undefined,
  signed = false,
  offerKind: "employment" | "internship" = "employment"
): string {
  const safeName =
    String(candidateName || "Candidate")
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "Candidate";
  const label = offerKind === "internship" ? "Internship_Offer_Letter" : "Offer_Letter";
  return `${safeName}_${label}${signed ? "_Signed" : ""}.pdf`;
}

export function buildInternshipCertificateFilename(candidateName: string | null | undefined): string {
  const safeName =
    String(candidateName || "Intern")
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "Intern";
  return `${safeName}_Internship_Certificate.pdf`;
}

export function computeEndDateIso(startDateIso: string | null | undefined, durationMonths: number | null | undefined): string | null {
  if (!startDateIso || !durationMonths || !Number.isFinite(durationMonths) || durationMonths < 1) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(startDateIso).trim());
  if (!m) return null;
  const startYear = Number(m[1]);
  const startMonth = Number(m[2]) - 1;
  const startDay = Number(m[3]);
  const probe = new Date(Date.UTC(startYear, startMonth, startDay));
  if (Number.isNaN(probe.getTime())) return null;
  // Clamp month-end overflow (e.g. 2026-01-31 + 1 mo -> 2026-02-27 instead of 2026-03-02)
  const targetMonthIndex = startMonth + Math.trunc(durationMonths);
  const targetYear = startYear + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const maxDayInTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(startDay, maxDayInTarget);
  const end = new Date(Date.UTC(targetYear, targetMonth, clampedDay));
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}

export function buildOfferMergeValues(input: OfferRenderInput): Record<string, string> {
  const currency = String(input.currency || "INR").trim().toUpperCase();
  const ctcNum = Number(input.ctcAnnual ?? 0);
  const monthlyNum = Number.isFinite(ctcNum) && ctcNum > 0 ? Math.round(ctcNum / 12) : null;
  const fixedVal = input.fixedPay != null && input.fixedPay !== "" ? formatOfferCurrency(input.fixedPay, currency) : formatOfferCurrency(ctcNum, currency);
  const variableVal =
    input.variablePay != null && input.variablePay !== "" && Number(input.variablePay) > 0
      ? formatOfferCurrency(input.variablePay, currency)
      : "Nil";
  const bonusVal =
    input.joiningBonus != null && input.joiningBonus !== "" && Number(input.joiningBonus) > 0
      ? formatOfferCurrency(input.joiningBonus, currency)
      : "Nil";

  const base: Record<string, string> = {
    offer_ref: formatOfferReference(input.id, input.issueDate),
    today_date: formatOfferDate(input.issueDate || new Date()),
    candidate_name: String(input.candidateName || "Candidate").trim(),
    candidate_email: String(input.candidateEmail || "").trim(),
    company_name: String(input.companyName || "AASTHIX").trim(),
    job_title: String(input.jobTitle || input.designation || "Role").trim(),
    designation: String(input.designation || input.jobTitle || "Role").trim(),
    department: String(input.department || "General").trim(),
    work_location: String(input.workLocation || "India").trim(),
    employment_type: String(input.employmentType || "Full Time").trim(),
    currency,
    ctc_annual: formatOfferCurrency(ctcNum, currency),
    ctc_monthly: monthlyNum != null ? formatOfferCurrency(monthlyNum, currency) : "Not applicable",
    fixed_pay: fixedVal,
    variable_pay: variableVal,
    joining_bonus: bonusVal,
    joining_date: formatOfferDate(input.joiningDate),
    expiry_date: formatOfferDate(input.expiryDate),
    probation_months: String(input.probationMonths ?? 6),
    notice_period_days: String(input.noticePeriodDays ?? 30),
    signatory_name: String(input.signatoryName || "Hiring Team").trim(),
    signatory_title: String(input.signatoryTitle || "Talent & Operations").trim(),
  };

  if (input.customFields && typeof input.customFields === "object") {
    for (const [k, v] of Object.entries(input.customFields)) {
      const key = k.trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
      if (key && !(key in base) && v != null) {
        base[key] = String(v).trim();
      }
    }
  }
  return base;
}

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export function findUnknownMergeFields(template: string, customKeys: string[] = []): string[] {
  const allowed = new Set([...ALLOWED_OFFER_MERGE_KEYS, ...customKeys.map((k) => k.trim().toLowerCase())]);
  const unknown = new Set<string>();
  for (const match of String(template || "").matchAll(PLACEHOLDER_RE)) {
    const key = match[1].toLowerCase();
    if (!allowed.has(key)) unknown.add(key);
  }
  return [...unknown];
}

export function renderOfferTemplate(template: string, values: Record<string, string>): string {
  return String(template || "").replace(PLACEHOLDER_RE, (_, rawKey: string) => {
    const key = String(rawKey).toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : "";
  });
}

export function buildSampleOfferValues(): Record<string, string> {
  return Object.fromEntries(OFFER_MERGE_FIELDS.map((f) => [f.key, f.sample]));
}
