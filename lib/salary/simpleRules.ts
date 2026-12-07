import { z } from "zod";
import {
  policySchema,
  taxProfileSchema,
  fiscalYear,
  type TaxProfile,
} from "./ctcTypes";
export const SIMPLE_RULE_VERSION = "india-salary-2026-simple-v1";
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
    state: z.literal("TG"),
    city: z.string().trim().max(120).default(""),
    headcount: z.number().int().min(1).max(100000),
    highestHeadcount: z.number().int().min(1).max(100000).nullable(),
    pfRegistered: z.boolean(),
    esiRegistered: z.boolean(),
    ordinaryOffice: z.boolean().nullable(),
    minimumWage: money.refine((n) => n > 0).nullable(),
    wageCategory: z.string().trim().max(200).default(""),
    minimumFrom: month.nullable(),
    minimumThrough: month.nullable(),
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
export type MinimumWageField =
  | "minimumWage"
  | "wageCategory"
  | "minimumFrom"
  | "minimumThrough"
  | "minimumReference";
export function minimumWageIssues(f: CompanyFacts, salaryMonth: string) {
  const issues: { field: MinimumWageField; message: string }[] = [];
  if (!f.wageCategory)
    issues.push({
      field: "wageCategory",
      message:
        "Staff wage category: enter the job classification from the minimum wage schedule.",
    });
  else if (!/[\p{L}]/u.test(f.wageCategory))
    issues.push({
      field: "wageCategory",
      message: `Staff wage category: “${f.wageCategory}” is an amount or code. Enter the job classification from the minimum wage schedule.`,
    });
  if (!f.minimumWage)
    issues.push({
      field: "minimumWage",
      message:
        "Applicable minimum monthly wage: enter the verified minimum wage amount, not the employee’s agreed salary.",
    });
  if (!f.minimumFrom)
    issues.push({
      field: "minimumFrom",
      message:
        "Wage floor applicable from: enter the first month covered by the minimum wage source.",
    });
  else if (salaryMonth < f.minimumFrom)
    issues.push({
      field: "minimumFrom",
      message: `Wage floor applicable from: ${f.minimumFrom} is after salary month ${salaryMonth}. Use a verified minimum wage rate covering ${salaryMonth}.`,
    });
  if (!f.minimumThrough)
    issues.push({
      field: "minimumThrough",
      message:
        "Wage floor valid through: enter the last month covered by the minimum wage source.",
    });
  else if (salaryMonth > f.minimumThrough)
    issues.push({
      field: "minimumThrough",
      message: `Wage floor valid through: ${f.minimumThrough} is before salary month ${salaryMonth}. Use a verified minimum wage rate covering ${salaryMonth}.`,
    });
  if (!f.minimumReference)
    issues.push({
      field: "minimumReference",
      message:
        "Notification / verification reference: add the source used to confirm the minimum wage and its dates.",
    });
  return issues;
}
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
          .max(10)
          .refine(
            (v) => !v || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v),
            "Enter a valid PAN.",
          )
          .optional(),
        uanNumber: z
          .string()
          .max(20)
          .refine((v) => !v || /^\d+$/.test(v), "UAN must contain digits.")
          .optional(),
        pfNumber: z.string().max(80).optional(),
        bankAccountNumber: z.string().max(80).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (v) => v.amount <= (v.basis === "annual_ctc" ? 3000000 : 250000),
    "Packages are limited to ₹30 lakh annual CTC.",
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
  pending.push(...minimumWageIssues(f, m).map((issue) => issue.message));
  if (!["FY 2025-26", "FY 2026-27"].includes(fiscalYear(m)))
    pending.push(
      "Government tax rules are not yet published in this application for this financial year.",
    );
  if (m === "2026-09" && f.pfRegistered)
    pending.push(
      "September 2026 PF transition needs a separate reviewed calculation.",
    );
  return pending;
}
export function managedPolicy(
  f: CompanyFacts | undefined,
  m: string,
  indicative = false,
) {
  return policySchema.parse({
    minimumMonthlyWage: indicative ? 0.01 : f?.minimumWage,
    minimumWageBasis: indicative ? "cash_gross" : "statutory",
    basicPercent: 50,
    adjustBasicForMinimumWage: !indicative,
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
    minimumWageConfirmed: true,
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
