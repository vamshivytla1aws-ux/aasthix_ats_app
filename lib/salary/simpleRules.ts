import { z } from "zod";
import {
  policySchema,
  taxProfileSchema,
  fiscalYear,
  type TaxProfile,
} from "./ctcTypes";
export const SIMPLE_RULE_VERSION = "india-salary-2026-simple-v2";
export const RULE_SOURCES = [
  "https://www.labour.gov.in/static/uploads/2026/11/da640b1558a315e81e22ce5ac12f463f.pdf",
  "https://www.pib.gov.in/PressReleasePage.aspx?PRID=2310973",
  "https://ptax.tgct.gov.in/tgportal/AllActs/APPT/APPTSchedule.aspx",
  "https://www.incometax.gov.in/iec/foportal/sites/default/files/2024-07/New%20vs%20Old%20Regime%20FAQs.pdf",
];
const money = z
  .number()
  .finite()
  .min(0)
  .max(100000000)
  .refine(
    (n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001,
    "Use two decimal places.",
  );
const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
export const companyFactsSchema = z
  .object({
    salaryWorkflowVersion: z.union([z.literal(1), z.literal(2)]).default(1),
    state: z.literal("TG"),
    city: z.string().trim().max(120).default(""),
    headcount: z.number().int().min(1).max(100000),
    highestHeadcount: z.number().int().min(1).max(100000).nullable(),
    pfRegistered: z.boolean(),
    esiRegistered: z.boolean(),
    ordinaryOffice: z.boolean().nullable(),
    minimumWage: money
      .refine((n) => n > 0)
      .nullable()
      .default(null),
    wageCategory: z.string().trim().max(200).default(""),
    minimumFrom: month.nullable().default(null),
    minimumThrough: month.nullable().default(null),
    minimumReference: z.string().trim().max(2000).default(""),
  })
  .strict()
  .refine(
    (v) => v.highestHeadcount == null || v.highestHeadcount >= v.headcount,
    "Highest headcount cannot be less than current headcount.",
  )
  .refine(
    (v) =>
      !v.minimumFrom || !v.minimumThrough || v.minimumFrom <= v.minimumThrough,
    "Check the wage-floor dates.",
  );
export type CompanyFacts = z.infer<typeof companyFactsSchema>;
export const simpleInputSchema = z
  .object({
    employeeId: z.number().int().positive(),
    month,
    basis: z.enum([
      "monthly_gross",
      "monthly_net",
      "monthly_ctc",
      "annual_ctc",
    ]),
    amount: money.refine((n) => n > 0),
    pfEnabled: z.boolean().optional(),
    identifiers: z
      .object({
        pan: z
          .string()
          .trim()
          .toUpperCase()
          .max(10)
          .refine(
            (v) => !v || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v),
            "Enter a valid PAN.",
          )
          .optional(),
        uanNumber: z
          .string()
          .trim()
          .refine((v) => !v || /^[0-9]{12}$/.test(v), "Enter a 12-digit UAN.")
          .optional(),
        pfNumber: z.string().max(80).optional(),
        bankAccountNumber: z
          .string()
          .trim()
          .refine((v) => !v || /^[0-9]{6,34}$/.test(v), "Enter a bank account number with 6 to 34 digits.")
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (v) => v.amount <= (v.basis === "annual_ctc" ? 10_000_000 : 833333),
    "Packages are limited to ₹1 crore annual CTC.",
  );
export const employeeFactsSchema = z
  .object({
    resident: z.boolean(),
    ageBand: z.enum(["under60", "60to79", "80plus"]),
    pfMember: z.boolean(),
    earlierPayrollComplete: z.literal(true),
    regime: z.enum(["new_regime", "old_regime"]).default("new_regime"),
    declarations: taxProfileSchema
      .pick({
        old80C: true,
        old80DSelf: true,
        old80DParents: true,
        medicalSelfSenior: true,
        medicalParentsSenior: true,
        oldNpsSelf: true,
        oldOtherDeductions: true,
        rentMonthly: true,
        hraMetro: true,
        previousSalary: true,
        previousEmployeePf: true,
        previousExemptions: true,
        previousTds: true,
        otherOrdinaryIncome: true,
        housePropertyLoss: true,
        specialRateIncome: true,
        openingThroughMonth: true,
        openingGross: true,
        openingTds: true,
        openingEmployeePf: true,
        openingProfessionalTax: true,
        openingHraExemption: true,
        remainingTaxableBonus: true,
      })
      .partial()
      .optional(),
  })
  .strict();
export type EmployeeFacts = z.infer<typeof employeeFactsSchema>;
export function companyBlockers(f: CompanyFacts | undefined, m: string) {
  if (!f) return ["Save the short company payroll settings."];
  const pending: string[] = [];
  if (f.salaryWorkflowVersion !== 2)
    pending.push(
      "Save company payroll settings once to use the simplified salary workflow.",
    );
  if (!f.city) pending.push("Enter the staff work city/district.");
  if (f.highestHeadcount == null)
    pending.push(
      "Confirm the highest company headcount, including contract staff.",
    );
  if (f.ordinaryOffice == null)
    pending.push("Confirm whether the company does ordinary office work.");
  const peak = f.highestHeadcount ?? f.headcount;
  if (!f.esiRegistered && (peak >= 10 || f.ordinaryOffice === false))
    pending.push(
      "ESI coverage needs registration/applicability review for these company facts.",
    );
  if (peak >= 20)
    pending.push(
      "Statutory bonus provision needs a reviewed amount for this establishment.",
    );
  if (!["FY 2025-26", "FY 2026-27"].includes(fiscalYear(m)))
    pending.push(
      "Government tax rules are not yet published in this application for this financial year.",
    );
  // PF transition readiness is employee-specific and is enforced by loadCtcContext.
  // Publishing the month must not block employees whose confirmed PF coverage is off.
  return pending;
}
export function managedPolicy(
  f: CompanyFacts | undefined,
  m: string,
  _indicative?: boolean,
) {
  return policySchema.parse({
    minimumWageCheck: "not_performed",
    minimumMonthlyWage: null,
    minimumWageBasis: "statutory",
    basicPercent: 50,
    adjustBasicForMinimumWage: false,
    hraPercentOfBasic: 40,
    wageFloorPercent: 50,
    includeEmployerPfInWages: true,
    includeBonusInWages: true,
    pfCeiling: m >= "2026-09" ? 25000 : 15000,
    employeePfPercent: 12,
    employerPfPercent: 12,
    pfCapProration: "paid_calendar_days",
    pfRound: "rupee",
    esiCeiling: 21000,
    employeeEsiPercent: 0.75,
    employerEsiPercent: 3.25,
    esiWageBasis: "statutory",
    esiRound: "ceil_rupee",
    gratuityMonthlyPercent: (15 / 26 / 12) * 100,
    bonusMonthly: 0,
    insuranceMonthly: 0,
    otherEmployerMonthly: 0,
    ptBands: [
      { above: 0, monthly: 0 },
      { above: 15000, monthly: 150 },
      { above: 20000, monthly: 200 },
    ],
    transitionApproved: false,
  });
}
export function managedProfile(
  f: CompanyFacts | undefined,
  m: string,
  e?: EmployeeFacts,
): TaxProfile {
  const fy = fiscalYear(m);
  const peak = f?.highestHeadcount ?? f?.headcount ?? 0;
  return taxProfileSchema.parse({
    regime: e?.regime ?? "new_regime",
    resident: e?.resident ?? true,
    ageAtYearEnd:
      e?.ageBand === "80plus" ? 80 : e?.ageBand === "60to79" ? 60 : 30,
    pfCovered: e?.pfMember ?? f?.pfRegistered ?? true,
    esiCovered: f?.esiRegistered ?? false,
    esiContinueUntil: null,
    gratuityCovered: peak >= 10,
    bonusCovered: false,
    minimumWageConfirmed: false,
    old80C: 0,
    old80DSelf: 0,
    old80DParents: 0,
    medicalSelfSenior: false,
    medicalParentsSenior: false,
    oldNpsSelf: 0,
    oldOtherDeductions: 0,
    rentMonthly: 0,
    hraMetro: false,
    previousSalary: 0,
    previousEmployeePf: 0,
    previousExemptions: 0,
    previousTds: 0,
    otherOrdinaryIncome: 0,
    housePropertyLoss: 0,
    specialRateIncome: false,
    additionalEmployeeDeduction: 0,
    priorCompanyPayrollReviewed: true,
    openingThroughMonth: fy.slice(3, 7) + "-03",
    openingGross: 0,
    openingTds: 0,
    openingEmployeePf: 0,
    openingProfessionalTax: 0,
    openingHraExemption: 0,
    remainingTaxableBonus: 0,
  });
}
