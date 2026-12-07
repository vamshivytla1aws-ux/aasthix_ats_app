import { z } from "zod";
const money = z
  .number()
  .finite()
  .min(0)
  .max(100_000_000)
  .refine(
    (n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001,
    "Use up to two decimal places.",
  );
const percentage = z.number().finite().min(0).max(100);
export const policySchema = z
  .object({
    minimumWageCheck: z
      .enum(["configured", "not_performed"])
      .default("configured"),
    minimumMonthlyWage: money.refine((n) => n > 0).nullable(),
    minimumWageBasis: z.enum(["cash_gross", "statutory", "basic_da"]),
    basicPercent: percentage.default(50),
    adjustBasicForMinimumWage: z.boolean().default(false),
    hraPercentOfBasic: percentage.default(40),
    wageFloorPercent: percentage,
    includeEmployerPfInWages: z.boolean(),
    includeBonusInWages: z.boolean(),
    pfCeiling: money,
    employeePfPercent: percentage,
    employerPfPercent: percentage,
    pfCapProration: z.enum(["paid_calendar_days", "full_month"]),
    pfRound: z.enum(["rupee", "paise"]),
    esiCeiling: money,
    employeeEsiPercent: percentage,
    employerEsiPercent: percentage,
    esiWageBasis: z.enum(["statutory", "cash_gross"]),
    esiRound: z.enum(["ceil_rupee", "paise"]),
    gratuityMonthlyPercent: percentage,
    bonusMonthly: money,
    insuranceMonthly: money,
    otherEmployerMonthly: money,
    ptBands: z
      .array(
        z.object({ above: money, monthly: money, february: money.optional() }),
      )
      .min(1),
    transitionApproved: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.minimumWageCheck === "configured" &&
      value.minimumMonthlyWage === null
    )
      ctx.addIssue({
        code: "custom",
        path: ["minimumMonthlyWage"],
        message: "Enter the configured minimum wage.",
      });
    if (
      value.minimumWageCheck === "not_performed" &&
      (value.minimumMonthlyWage !== null || value.adjustBasicForMinimumWage)
    )
      ctx.addIssue({
        code: "custom",
        path: ["minimumMonthlyWage"],
        message:
          "An unperformed wage check must not claim a wage floor or adjust salary against one.",
      });
  });
export const taxProfileSchema = z
  .object({
    regime: z.enum(["new_regime", "old_regime"]),
    resident: z.boolean(),
    ageAtYearEnd: z.number().int().min(0).max(120),
    pfCovered: z.boolean(),
    esiCovered: z.boolean(),
    esiContinueUntil: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    gratuityCovered: z.boolean(),
    bonusCovered: z.boolean(),
    minimumWageConfirmed: z.boolean(),
    old80C: money.refine((n) => n <= 150000),
    old80DSelf: money,
    old80DParents: money,
    medicalSelfSenior: z.boolean(),
    medicalParentsSenior: z.boolean(),
    oldNpsSelf: money.refine((n) => n <= 50000),
    oldOtherDeductions: money,
    rentMonthly: money,
    hraMetro: z.boolean(),
    previousSalary: money,
    previousEmployeePf: money,
    previousExemptions: money,
    previousTds: money,
    otherOrdinaryIncome: money,
    housePropertyLoss: money.refine((n) => n <= 200000),
    specialRateIncome: z.boolean(),
    additionalEmployeeDeduction: money.default(0),
    priorCompanyPayrollReviewed: z.literal(true),
    openingThroughMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    openingGross: money,
    openingTds: money,
    openingEmployeePf: money,
    openingProfessionalTax: money,
    openingHraExemption: money,
    remainingTaxableBonus: money,
  })
  .strict();
export type PayrollPolicy = z.infer<typeof policySchema>;
export type TaxProfile = z.infer<typeof taxProfileSchema>;
export type PackageBasis =
  "annual_ctc" | "monthly_ctc" | "monthly_gross" | "monthly_net";
export type StoredCtcPackage = {
  version: 1;
  basis: PackageBasis;
  amount: number;
  grossMonthly: number;
  ctcAnnual: number;
  policyId: number;
  templateId: number | null;
  quote: unknown;
  approvedBy: number;
  pfEnabled?: boolean;
};
export const round = (v: number) =>
  Math.round((v + Number.EPSILON) * 100) / 100;
export const employerCostLabels: Record<string, string> = {
  employerPf: "Employer PF / EPS",
  employerEsi: "Employer ESI",
  gratuity: "Gratuity provision",
  bonus: "Statutory bonus provision",
  insurance: "Approved insurance",
  otherEmployer: "Other agreed employer benefits",
};
export function fiscalYear(month: string) {
  const year =
    Number(month.slice(0, 4)) - (Number(month.slice(5, 7)) < 4 ? 1 : 0);
  return `FY ${year}-${String(year + 1).slice(-2)}`;
}
export function validateMonth(month: string) {
  if (!/^(20\d\d|[2-9]\d{3})-(0[1-9]|1[0-2])$/.test(month))
    throw new Error("Choose a valid salary month.");
  return month;
}
