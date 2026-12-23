import { pool, query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { buildClientInvoicePdf, type ClientInvoiceParty } from "@/lib/pdf/clientInvoicePdf";

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
  "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
  "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function twoDigits(n: number) {
  if (n < 20) return ONES[n];
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return `${TENS[ten]}${one ? ` ${ONES[one]}` : ""}`.trim();
}

function threeDigits(n: number) {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return `${h ? `${ONES[h]} Hundred` : ""}${h && rest ? " " : ""}${rest ? twoDigits(rest) : ""}`.trim();
}

function integerToIndianWords(n: number) {
  if (n === 0) return "Zero";
  let num = Math.floor(Math.abs(n));
  const parts: string[] = [];
  const crore = Math.floor(num / 10000000); num %= 10000000;
  const lakh = Math.floor(num / 100000); num %= 100000;
  const thousand = Math.floor(num / 1000); num %= 1000;
  if (crore) parts.push(`${twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (num) parts.push(threeDigits(num));
  return parts.join(" ").trim();
}

/** Formats amounts in Tally invoice words: "INR Two Lakh Eighteen Thousand ... and Forty Seven Paise Only" */
export function formatInrInvoiceWords(amount: number, lowercasePaise = false) {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  const totalPaise = Math.round(safe * 100);
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;
  const rWords = integerToIndianWords(rupees);
  if (paise <= 0) return `INR ${rWords} Only`;
  return `INR ${rWords} and ${twoDigits(paise)} ${lowercasePaise ? "paise" : "Paise"} Only`;
}

export function daysInBillingMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function toIsoDateOnly(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/** "2026-10-15" -> "15-Oct-26" */
export function formatTallyDate(isoDate: string): string {
  const iso = toIsoDateOnly(isoDate);
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const shortMonth = MONTH_SHORT[m - 1] || "Jan";
  return `${String(d).padStart(2, "0")}-${shortMonth}-${String(y).slice(-2)}`;
}

/** Suggests 15th of the following month (matching Sep 2026 -> 15-Oct-26). */
export function defaultInvoiceDateForPeriod(year: number, month: number): string {
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-15`;
}

/** Suggests pre-DOJ days as absent when billing month matches the employee's DOJ month. */
export function suggestedPreDojAbsentDays(dojIso: string | null | undefined, year: number, month: number): number {
  const clean = toIsoDateOnly(dojIso);
  if (!clean) return 0;
  const [jy, jm, jd] = clean.split("-").map(Number);
  if (jy === year && jm === month && jd > 1) {
    const dim = daysInBillingMonth(year, month);
    return Math.min(dim, jd - 1);
  }
  return 0;
}

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export type InvoiceCalculationResult = {
  year: number;
  month: number;
  daysInMonth: number;
  absentDays: number;
  workedDays: number;
  monthlyBillingInr: number;
  dailyRateInr: number;
  taxableAmountInr: number;
  gstRatePercent: number;
  igstAmountInr: number;
  totalAmountInr: number;
  amountInWords: string;
  taxInWords: string;
};

export function calculateClientInvoice(input: {
  monthlyBillingInr: number;
  year: number;
  month: number;
  absentDays: number;
  gstRatePercent?: number;
}): InvoiceCalculationResult {
  const { year, month } = input;
  const daysInMonth = daysInBillingMonth(year, month);
  const monthlyBillingInr = round2(Number(input.monthlyBillingInr));
  const absentDays = round2(Number(input.absentDays));
  const gstRatePercent = round2(input.gstRatePercent == null ? 18 : Number(input.gstRatePercent));

  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error("Enter a valid billing year.");
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Enter a valid billing month (1-12).");
  }
  if (!Number.isFinite(monthlyBillingInr) || monthlyBillingInr <= 0) {
    throw new Error("Monthly billing amount must be greater than zero.");
  }
  if (!Number.isFinite(absentDays) || absentDays < 0 || absentDays > daysInMonth) {
    throw new Error(`Absent days must be between 0 and ${daysInMonth}.`);
  }
  if (!Number.isFinite(gstRatePercent) || gstRatePercent < 0 || gstRatePercent > 28) {
    throw new Error("GST rate must be between 0% and 28%.");
  }

  const workedDays = round2(daysInMonth - absentDays);
  const dailyRateInr = Math.round((monthlyBillingInr / daysInMonth) * 10000) / 10000;
  // Use exact paise ratio; avoid rounding drift when absentDays === 0
  const taxablePaise =
    absentDays === 0
      ? Math.round(monthlyBillingInr * 100)
      : Math.round((Math.round(monthlyBillingInr * 100) * workedDays) / daysInMonth);
  const taxableAmountInr = taxablePaise / 100;
  const igstPaise = Math.round((taxablePaise * gstRatePercent) / 100);
  const igstAmountInr = igstPaise / 100;
  const totalAmountInr = (taxablePaise + igstPaise) / 100;

  return {
    year,
    month,
    daysInMonth,
    absentDays,
    workedDays,
    monthlyBillingInr,
    dailyRateInr,
    taxableAmountInr,
    gstRatePercent,
    igstAmountInr,
    totalAmountInr,
    amountInWords: formatInrInvoiceWords(totalAmountInr, false),
    taxInWords: formatInrInvoiceWords(igstAmountInr, true),
  };
}

function maskValue(value: string | null | undefined, visibleTail = 4): string | null {
  const s = String(value || "").trim();
  if (!s) return null;
  if (s.length <= visibleTail) return "••••";
  return `••••${s.slice(-visibleTail)}`;
}

function parseAddressLines(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x || "").trim()).filter(Boolean);
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x || "").trim()).filter(Boolean);
    } catch {
      return raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    }
  }
  return [];
}

export type InvoiceProfileRecord = {
  id: number;
  full_name: string;
  role_label: string;
  date_of_joining: string | null;
  monthly_billing_inr: number;
  hsn_sac: string;
  gst_rate_percent: number;
  seller: ClientInvoiceParty;
  consignee: ClientInvoiceParty;
  buyer: ClientInvoiceParty;
  bank_name: string | null;
  account_holder_name: string | null;
  account_number_masked: string | null;
  ifsc_code: string | null;
  branch_name: string | null;
  pan_masked: string | null;
  uan_masked: string | null;
  has_bank_details: boolean;
  is_active: boolean;
};

function mapProfileRow(row: any, reveal = false): InvoiceProfileRecord & {
  account_number?: string | null;
  pan?: string | null;
  uan_number?: string | null;
} {
  const base: InvoiceProfileRecord = {
    id: Number(row.id),
    full_name: String(row.full_name || ""),
    role_label: String(row.role_label || ""),
    date_of_joining: toIsoDateOnly(row.date_of_joining),
    monthly_billing_inr: Number(row.monthly_billing_inr || 0),
    hsn_sac: String(row.hsn_sac || "998512"),
    gst_rate_percent: Number(row.gst_rate_percent ?? 18),
    seller: {
      name: String(row.seller_name || ""),
      addressLines: parseAddressLines(row.seller_address_lines),
      gstin: String(row.seller_gstin || ""),
      stateName: String(row.seller_state_name || ""),
      stateCode: String(row.seller_state_code || ""),
    },
    consignee: {
      name: String(row.consignee_name || ""),
      addressLines: parseAddressLines(row.consignee_address_lines),
      gstin: String(row.consignee_gstin || ""),
      stateName: String(row.consignee_state_name || ""),
      stateCode: String(row.consignee_state_code || ""),
    },
    buyer: {
      name: String(row.buyer_name || ""),
      addressLines: parseAddressLines(row.buyer_address_lines),
      gstin: String(row.buyer_gstin || ""),
      stateName: String(row.buyer_state_name || ""),
      stateCode: String(row.buyer_state_code || ""),
    },
    bank_name: row.bank_name ? String(row.bank_name) : null,
    account_holder_name: row.account_holder_name ? String(row.account_holder_name) : null,
    account_number_masked: maskValue(row.account_number),
    ifsc_code: row.ifsc_code ? String(row.ifsc_code) : null,
    branch_name: row.branch_name ? String(row.branch_name) : null,
    pan_masked: maskValue(row.pan),
    uan_masked: maskValue(row.uan_number),
    has_bank_details: Boolean(row.account_number || row.pan || row.uan_number),
    is_active: Boolean(row.is_active),
  };
  if (reveal) {
    return {
      ...base,
      account_number: row.account_number ? String(row.account_number) : null,
      pan: row.pan ? String(row.pan) : null,
      uan_number: row.uan_number ? String(row.uan_number) : null,
    };
  }
  return base;
}

export async function listInvoiceProfiles(reveal = false) {
  const res = await query(`SELECT * FROM hrms_invoice_profiles ORDER BY id ASC`, []);
  return res.rows.map((r: any) => mapProfileRow(r, reveal));
}

export async function suggestNextInvoiceNumber(): Promise<string> {
  const res = await query(`SELECT invoice_number FROM hrms_client_invoices`, []);
  let maxNum = 6; // Invoices up to B2B/06 have already been sent -> start auto sequence at B2B/07
  for (const row of res.rows as Array<{ invoice_number?: string }>) {
    const m = /^B2B\/(\d+)$/i.exec(String(row.invoice_number || "").trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > maxNum) maxNum = n;
    }
  }
  const next = maxNum + 1;
  return `B2B/${String(next).padStart(2, "0")}`;
}

export async function listClientInvoices() {
  const res = await query(
    `SELECT i.id, i.profile_id, p.full_name AS employee_name, i.invoice_number, i.invoice_date::text AS invoice_date,
            i.billing_month, i.billing_year, i.days_in_month, i.absent_days, i.worked_days,
            i.monthly_billing_inr, i.daily_rate_inr, i.taxable_amount_inr, i.gst_rate_percent,
            i.igst_amount_inr, i.total_amount_inr, i.amount_in_words, i.tax_in_words, i.description, i.created_at
     FROM hrms_client_invoices i
     JOIN hrms_invoice_profiles p ON p.id = i.profile_id
     ORDER BY i.billing_year DESC, i.billing_month DESC, i.id DESC`,
    [],
  );
  return res.rows.map((r: any) => ({
    ...r,
    id: Number(r.id),
    profile_id: Number(r.profile_id),
    invoice_date: toIsoDateOnly(r.invoice_date) || String(r.invoice_date || "").slice(0, 10),
    billing_month: Number(r.billing_month),
    billing_year: Number(r.billing_year),
    days_in_month: Number(r.days_in_month),
    absent_days: Number(r.absent_days),
    worked_days: Number(r.worked_days),
    monthly_billing_inr: Number(r.monthly_billing_inr),
    daily_rate_inr: Number(r.daily_rate_inr),
    taxable_amount_inr: Number(r.taxable_amount_inr),
    gst_rate_percent: Number(r.gst_rate_percent),
    igst_amount_inr: Number(r.igst_amount_inr),
    total_amount_inr: Number(r.total_amount_inr),
  }));
}

export async function generateClientInvoiceRecord(input: {
  profileId: number;
  year: number;
  month: number;
  absentDays: number;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  descriptionOverride?: string | null;
  actorUserId: number;
}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const profRes = await client.query(`SELECT * FROM hrms_invoice_profiles WHERE id = $1 LIMIT 1`, [input.profileId]);
    if (!profRes.rowCount) {
      const err = new Error("Invoice profile not found.");
      (err as Error & { code?: string }).code = "NOT_FOUND";
      throw err;
    }
    const profile = mapProfileRow(profRes.rows[0], false);
    const calc = calculateClientInvoice({
      monthlyBillingInr: profile.monthly_billing_inr,
      year: input.year,
      month: input.month,
      absentDays: input.absentDays,
      gstRatePercent: profile.gst_rate_percent,
    });

    const dupPeriod = await client.query(
      `SELECT id, invoice_number FROM hrms_client_invoices WHERE profile_id = $1 AND billing_year = $2 AND billing_month = $3 LIMIT 1`,
      [input.profileId, input.year, input.month],
    );
    if (dupPeriod.rowCount) {
      const err = new Error(
        `An invoice (${dupPeriod.rows[0].invoice_number}) already exists for ${profile.full_name} for ${MONTH_SHORT[input.month - 1]} ${input.year}. Delete it first to regenerate.`,
      );
      (err as Error & { code?: string }).code = "DUPLICATE_INVOICE";
      throw err;
    }

    let invoiceNumber = String(input.invoiceNumber || "").trim();
    if (!invoiceNumber) {
      const existingNums = await client.query(`SELECT invoice_number FROM hrms_client_invoices`, []);
      let maxNum = 6;
      for (const row of existingNums.rows as Array<{ invoice_number?: string }>) {
        const m = /^B2B\/(\d+)$/i.exec(String(row.invoice_number || "").trim());
        if (m && Number(m[1]) > maxNum) maxNum = Number(m[1]);
      }
      invoiceNumber = `B2B/${String(maxNum + 1).padStart(2, "0")}`;
    }

    const invoiceDate = toIsoDateOnly(input.invoiceDate) || defaultInvoiceDateForPeriod(input.year, input.month);
    const description =
      String(input.descriptionOverride || "").trim() ||
      `Recruitment Services fee of ${profile.full_name} for ${profile.role_label}`;

    // Strictly client-facing snapshot: NEVER include personal employee bank/PAN/UAN details.
    const snapshot = {
      seller: profile.seller,
      consignee: profile.consignee,
      buyer: profile.buyer,
      hsnSac: profile.hsn_sac,
      gstRatePercent: profile.gst_rate_percent,
      employeeName: profile.full_name,
      roleLabel: profile.role_label,
    };

    const pdfBuffer = await buildClientInvoicePdf({
      invoiceNumber,
      invoiceDateLabel: formatTallyDate(invoiceDate),
      description,
      hsnSac: profile.hsn_sac,
      gstRatePercent: calc.gstRatePercent,
      taxableAmountInr: calc.taxableAmountInr,
      igstAmountInr: calc.igstAmountInr,
      totalAmountInr: calc.totalAmountInr,
      amountInWords: calc.amountInWords,
      taxInWords: calc.taxInWords,
      seller: profile.seller,
      consignee: profile.consignee,
      buyer: profile.buyer,
    });

    const ins = await client.query(
      `INSERT INTO hrms_client_invoices (
         profile_id, invoice_number, invoice_date, billing_month, billing_year,
         days_in_month, absent_days, worked_days, monthly_billing_inr, daily_rate_inr,
         taxable_amount_inr, gst_rate_percent, igst_amount_inr, total_amount_inr,
         amount_in_words, tax_in_words, description, snapshot, pdf_blob, created_by_user_id
       ) VALUES (
         $1, $2, $3::date, $4, $5,
         $6, $7, $8, $9, $10,
         $11, $12, $13, $14,
         $15, $16, $17, $18::jsonb, $19, $20
       )
       RETURNING id, invoice_number, invoice_date::text AS invoice_date, billing_month, billing_year,
                 days_in_month, absent_days, worked_days, monthly_billing_inr, daily_rate_inr,
                 taxable_amount_inr, gst_rate_percent, igst_amount_inr, total_amount_inr,
                 amount_in_words, tax_in_words, description, created_at`,
      [
        input.profileId, invoiceNumber, invoiceDate, input.month, input.year,
        calc.daysInMonth, calc.absentDays, calc.workedDays, calc.monthlyBillingInr, calc.dailyRateInr,
        calc.taxableAmountInr, calc.gstRatePercent, calc.igstAmountInr, calc.totalAmountInr,
        calc.amountInWords, calc.taxInWords, description, JSON.stringify(snapshot), pdfBuffer, input.actorUserId,
      ],
    );
    await client.query("COMMIT");

    const row = ins.rows[0];
    await writeAuditLog({
      actorUserId: input.actorUserId,
      action: "hrms.client_invoice.generated",
      metadata: {
        invoice_id: Number(row.id),
        invoice_number: invoiceNumber,
        profile_id: input.profileId,
        employee_name: profile.full_name,
        period: `${input.year}-${String(input.month).padStart(2, "0")}`,
        absent_days: calc.absentDays,
        total_amount_inr: calc.totalAmountInr,
      },
    });
    return {
      ...row,
      id: Number(row.id),
      employee_name: profile.full_name,
      invoice_date: toIsoDateOnly(row.invoice_date) || invoiceDate,
      billing_month: Number(row.billing_month),
      billing_year: Number(row.billing_year),
      days_in_month: Number(row.days_in_month),
      absent_days: Number(row.absent_days),
      worked_days: Number(row.worked_days),
      monthly_billing_inr: Number(row.monthly_billing_inr),
      daily_rate_inr: Number(row.daily_rate_inr),
      taxable_amount_inr: Number(row.taxable_amount_inr),
      gst_rate_percent: Number(row.gst_rate_percent),
      igst_amount_inr: Number(row.igst_amount_inr),
      total_amount_inr: Number(row.total_amount_inr),
    };
  } catch (err: any) {
    await client.query("ROLLBACK").catch(() => {});
    if (err?.code === "23505") {
      const dup = new Error("Invoice number or billing month already exists for this employee.");
      (dup as Error & { code?: string }).code = "DUPLICATE_INVOICE";
      throw dup;
    }
    throw err;
  } finally {
    client.release();
  }
}

export function buildInvoiceFilename(invoiceNumber: string, employeeName: string, year: number, month: number) {
  const safeNum = invoiceNumber.replace(/[^A-Za-z0-9_-]+/g, "-");
  const safeName = employeeName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `Invoice-${safeNum}-${safeName}-${MONTH_SHORT[month - 1] || "M"}-${year}.pdf`;
}
