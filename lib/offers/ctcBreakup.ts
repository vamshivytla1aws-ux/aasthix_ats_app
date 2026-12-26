import { OFFER_BREAKUP } from "@/lib/salary/agreed";
import { amountToRupeesWords } from "@/lib/salary/numberToWords";

export type OfferCtcBreakup = {
  basic: number;
  hra: number;
  special: number;
  conveyance: number;
  employerPf: number;
  other: number;
  professionalTax: number;
  employerPfDeduction: number;
  employeePf: number;
  tds: number;
};

export type OfferBreakupRow = {
  label: string;
  annual: number | null;
  monthly: number | null;
};

export type OfferBreakupComputed = {
  breakup: OfferCtcBreakup;
  incomeRows: OfferBreakupRow[];
  deductionRows: OfferBreakupRow[];
  totalAnnualIncome: number;
  totalMonthlyIncome: number;
  totalAnnualDeductions: number;
  totalMonthlyDeductions: number;
  netMonthly: number;
  netSalaryInWords: string;
  lpaLabel: string;
};

const REFERENCE_CTC = 1_800_000;

function nonNeg(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : fallback;
}

/**
 * Rough annual TDS estimator using India FY 2025-26 New Tax Regime slabs
 * (₹75,000 standard deduction + full rebate u/s 87A up to ₹12L taxable income + marginal relief + 4% cess).
 * Avoids a discontinuous cliff above ₹12L CTC.
 */
function estimateAnnualNewRegimeTds(grossAnnual: number, employeePfAnnual: number): number {
  const taxable = Math.max(0, grossAnnual - employeePfAnnual - 75_000);
  if (taxable <= 1_200_000) return 0;
  let tax = 0;
  const slabs: Array<[number, number, number]> = [
    [400_000, 800_000, 0.05],
    [800_000, 1_200_000, 0.1],
    [1_200_000, 1_600_000, 0.15],
    [1_600_000, 2_000_000, 0.2],
    [2_000_000, 2_400_000, 0.25],
    [2_400_000, Infinity, 0.3],
  ];
  for (const [low, high, rate] of slabs) {
    if (taxable > low) {
      tax += (Math.min(taxable, high) - low) * rate;
    }
  }
  const excessOver12L = taxable - 1_200_000;
  const baseTax = Math.min(tax, excessOver12L);
  return Math.round((baseTax * 1.04) / 100) * 100;
}

/**
 * Formats an annual CTC number into Indian LPA notation (e.g. 1800000 -> "18 LPA", 1250000 -> "12.5 LPA").
 */
export function formatLpaLabel(ctcAnnual: number | string | null | undefined): string {
  const num = Number(ctcAnnual);
  if (!Number.isFinite(num) || num <= 0) return "-";
  const lpa = num / 100_000;
  const formatted = Number.isInteger(lpa) ? String(lpa) : lpa.toFixed(2).replace(/\.?0+$/, "");
  return `${formatted} LPA`;
}

/**
 * Auto-calculates an editable AASTHIX CTC breakup from any Annual CTC.
 * At ₹18,00,000 it reproduces the exact reference table identically
 * (Basic 5,10,000 | HRA 2,55,000 | Special 1,70,000 | Conveyance 2,04,000 |
 *  Employer PF 21,600 | Other 6,39,400 | PT 2,400 | Emp PF 21,600 | TDS 1,44,200 | Net Monthly 1,34,183).
 */
export function buildDefaultBreakupForCtc(ctcAnnual: number | string): OfferCtcBreakup {
  const ctc = nonNeg(ctcAnnual, 0);
  if (ctc === REFERENCE_CTC) {
    return { ...OFFER_BREAKUP };
  }
  if (ctc === 0) {
    return {
      basic: 0,
      hra: 0,
      special: 0,
      conveyance: 0,
      employerPf: 0,
      other: 0,
      professionalTax: 0,
      employerPfDeduction: 0,
      employeePf: 0,
      tds: 0,
    };
  }

  const ratio = ctc / REFERENCE_CTC;
  const basic = Math.round((OFFER_BREAKUP.basic * ratio) / 100) * 100;
  const hra = Math.round((OFFER_BREAKUP.hra * ratio) / 100) * 100;
  const special = Math.round((OFFER_BREAKUP.special * ratio) / 100) * 100;
  const conveyance = Math.round((OFFER_BREAKUP.conveyance * ratio) / 100) * 100;
  const employerPf = ctc >= 300_000 ? 21_600 : Math.round(basic * 0.12);
  const rawOther = ctc - (basic + hra + special + conveyance + employerPf);
  const other = Math.max(0, rawOther);

  const professionalTax = ctc >= 240_000 ? 2_400 : 0;
  const employeePf = employerPf;
  const tds = estimateAnnualNewRegimeTds(ctc, employeePf);

  return {
    basic,
    hra,
    special,
    conveyance,
    employerPf,
    other,
    professionalTax,
    employerPfDeduction: employerPf,
    employeePf,
    tds,
  };
}

export function normalizeOfferCtcBreakup(
  raw: unknown,
  ctcAnnual: number | string
): OfferCtcBreakup {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return buildDefaultBreakupForCtc(ctcAnnual);
  }
  const obj = raw as Record<string, unknown>;
  const hasAny = Object.keys(OFFER_BREAKUP).some((k) => obj[k] !== undefined && obj[k] !== null && obj[k] !== "");
  if (!hasAny) {
    return buildDefaultBreakupForCtc(ctcAnnual);
  }
  const def = buildDefaultBreakupForCtc(ctcAnnual);
  return {
    basic: nonNeg(obj.basic, def.basic),
    hra: nonNeg(obj.hra, def.hra),
    special: nonNeg(obj.special, def.special),
    conveyance: nonNeg(obj.conveyance, def.conveyance),
    employerPf: nonNeg(obj.employerPf, def.employerPf),
    other: nonNeg(obj.other, def.other),
    professionalTax: nonNeg(obj.professionalTax, def.professionalTax),
    employerPfDeduction: nonNeg(obj.employerPfDeduction, def.employerPfDeduction),
    employeePf: nonNeg(obj.employeePf, def.employeePf),
    tds: nonNeg(obj.tds, def.tds),
  };
}

function monthlyOf(annual: number): number {
  return Math.round(annual / 12);
}

export function computeOfferBreakupTotals(
  raw: unknown,
  ctcAnnual: number | string
): OfferBreakupComputed {
  const b = normalizeOfferCtcBreakup(raw, ctcAnnual);
  const totalAnnualIncome = b.basic + b.hra + b.special + b.conveyance + b.employerPf + b.other;

  const baseMonthlySum =
    monthlyOf(b.basic) +
    monthlyOf(b.hra) +
    monthlyOf(b.special) +
    monthlyOf(b.conveyance) +
    monthlyOf(b.employerPf) +
    monthlyOf(b.other);
  const targetMonthly = monthlyOf(totalAnnualIncome);
  const otherMonthlyAdjusted = Math.max(0, monthlyOf(b.other) + (targetMonthly - baseMonthlySum));

  const incomeRows: OfferBreakupRow[] = [
    { label: "Basic Salary", annual: b.basic, monthly: monthlyOf(b.basic) },
    { label: "HRA", annual: b.hra, monthly: monthlyOf(b.hra) },
    { label: "Special Allowance", annual: b.special, monthly: monthlyOf(b.special) },
    { label: "Conveyance Allowance", annual: b.conveyance, monthly: monthlyOf(b.conveyance) },
    { label: "Employer PF", annual: b.employerPf, monthly: monthlyOf(b.employerPf) },
    { label: "Other Allowance", annual: b.other, monthly: otherMonthlyAdjusted },
  ];

  const totalMonthlyIncome = incomeRows.reduce((s, r) => s + (r.monthly || 0), 0);

  const ptMonthly = monthlyOf(b.professionalTax);
  const epfEmployerMonthly = monthlyOf(b.employerPfDeduction);
  const epfEmployeeMonthly = monthlyOf(b.employeePf);
  const tdsMonthly = monthlyOf(b.tds);

  const deductionRows: OfferBreakupRow[] = [
    { label: "Professional Tax", annual: b.professionalTax, monthly: ptMonthly },
    { label: "Employer PF", annual: b.employerPfDeduction, monthly: epfEmployerMonthly },
    { label: "Employee PF", annual: b.employeePf, monthly: epfEmployeeMonthly },
    { label: "TDS", annual: b.tds, monthly: tdsMonthly },
  ];

  const totalAnnualDeductions = b.professionalTax + b.employerPfDeduction + b.employeePf + b.tds;
  const totalMonthlyDeductions = ptMonthly + epfEmployerMonthly + epfEmployeeMonthly + tdsMonthly;
  const netMonthly = Math.max(0, totalMonthlyIncome - totalMonthlyDeductions);

  return {
    breakup: b,
    incomeRows,
    deductionRows,
    totalAnnualIncome,
    totalMonthlyIncome,
    totalAnnualDeductions,
    totalMonthlyDeductions,
    netMonthly,
    netSalaryInWords: amountToRupeesWords(netMonthly),
    lpaLabel: formatLpaLabel(totalAnnualIncome || ctcAnnual),
  };
}

export function formatIndianWhole(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "";
  return Math.round(value).toLocaleString("en-IN");
}
