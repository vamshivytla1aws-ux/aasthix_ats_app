import { describe, expect, it } from "vitest";
import {
  annualIncomeTax,
  calculateCtcMonth,
  monthCosts,
  quoteCtc,
} from "@/lib/salary/ctcCalculator";
import { policySchema, taxProfileSchema } from "@/lib/salary/ctcTypes";
export const policy = policySchema.parse({
  minimumMonthlyWage: 10000,
  minimumWageBasis: "cash_gross",
  basicPercent: 50,
  hraPercentOfBasic: 40,
  wageFloorPercent: 50,
  includeEmployerPfInWages: true,
  includeBonusInWages: true,
  pfCeiling: 25000,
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
});
export const profile = taxProfileSchema.parse({
  regime: "new_regime",
  resident: true,
  ageAtYearEnd: 30,
  pfCovered: true,
  esiCovered: true,
  esiContinueUntil: null,
  gratuityCovered: true,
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
  openingThroughMonth: "2026-03",
  openingGross: 0,
  openingTds: 0,
  openingEmployeePf: 0,
  openingProfessionalTax: 0,
  openingHraExemption: 0,
  remainingTaxableBonus: 0,
});
describe("verified Indian salary arithmetic, tax-year 2025-26/2026-27", () => {
  it("checks the approved minimum-wage basis and retains actual rent during unpaid leave", () => {
    expect(() =>
      quoteCtc(
        "monthly_gross",
        15000,
        { ...policy, minimumWageBasis: "basic_da" },
        profile,
        "2026-10",
      ),
    ).toThrow(/minimum wage/);
    const q = quoteCtc(
      "annual_ctc",
      300000,
      { ...policy, minimumWageBasis: "basic_da" },
      profile,
      "2026-10",
    );
    expect(q.cost.basic).toBeGreaterThanOrEqual(10000);
    const r = calculateCtcMonth(
      30000,
      policy,
      { ...profile, regime: "old_regime", rentMonthly: 2000 },
      "2026-10",
      31,
      15,
    );
    expect(r.hraExemption).toBeCloseTo(2000 - r.cost.basic * 0.1, 1);
  });
  it("applies the 12 lakh taxable rebate and marginal relief, not 12.75 lakh taxable", () => {
    expect(annualIncomeTax(1200000, "new_regime").annualTax).toBe(0);
    expect(annualIncomeTax(1210000, "new_regime")).toMatchObject({
      slabTax: 61500,
      marginalRelief: 51500,
      annualTax: 10400,
    });
    expect(annualIncomeTax(1300000, "new_regime").annualTax).toBe(78000);
    expect(annualIncomeTax(1200000, "new_regime", false).annualTax).toBe(62400);
  });
  it("matches full-year gross-30-lakh benchmarks and old-regime age bands", () => {
    expect(annualIncomeTax(3000000 - 75000, "new_regime").annualTax).toBe(
      475800,
    );
    expect(annualIncomeTax(3000000 - 50000, "old_regime").annualTax).toBe(
      725400,
    );
    expect(annualIncomeTax(300000, "old_regime", false, 65).annualTax).toBe(
      2600,
    );
    expect(annualIncomeTax(300000, "old_regime", true, 65).annualTax).toBe(0);
    expect(annualIncomeTax(500000, "old_regime", true, 80).slabTax).toBe(0);
  });
  it("turns monthly gross 15000 into annual cash 180000 plus separate company costs", () => {
    const q = quoteCtc("monthly_gross", 15000, policy, profile, "2026-10");
    expect(q.grossMonthly).toBe(15000);
    expect(q.ctcAnnual).toBeGreaterThan(180000);
    expect(q.cost.professionalTax).toBe(0);
    expect(q.selected.monthlyTds).toBe(0);
    expect(q.ctcAnnual).toBeCloseTo(
      (q.grossMonthly + q.cost.totalEmployer) * 12,
      2,
    );
    expect(q.cost.basic + q.cost.hra + q.cost.allowance).toBe(q.grossMonthly);
  });
  it.each([
    300000, 600000, 900000, 1200000, 1500000, 1800000, 2000000, 2400000,
    3000000, 987654.32,
  ])("keeps annual CTC %s within the agreed budget", (amount) => {
    const q = quoteCtc("annual_ctc", amount, policy, profile, "2026-10");
    expect(q.ctcAnnual).toBe(amount);
    expect(q.cost.companyCost * 12).toBeLessThanOrEqual(amount + 0.001);
    expect(q.budgetRoundingReserve).toBeGreaterThanOrEqual(0);
  });
  it("reverse-calculates take-home and reports threshold rounding instead of hiding a difference", () => {
    const q = quoteCtc("monthly_net", 15000, policy, profile, "2026-10");
    expect(q.selected.net).toBeGreaterThanOrEqual(15000);
    expect(q.selected.net).toBeLessThan(15001);
    expect(q.grossMonthly).toBeGreaterThan(15000);
    expect(q.ctcAnnual).toBeLessThan(10000000);
  });
  it("accepts a monthly company package with the same result as its annual budget", () => {
    const monthly = quoteCtc("monthly_ctc", 25000, policy, profile, "2026-10");
    const annual = quoteCtc("annual_ctc", 300000, policy, profile, "2026-10");
    expect(monthly.ctcAnnual).toBe(300000);
    expect(monthly.grossMonthly).toBe(annual.grossMonthly);
    expect(monthly.selected.net).toBe(annual.selected.net);
    expect(() =>
      quoteCtc("monthly_ctc", 833333.34, policy, profile, "2026-10"),
    ).toThrow(/1,00,00,000|1 crore/i);
  });
  it("checks budget, minimum wages, unsupported years and incomplete inputs", () => {
    expect(() =>
      quoteCtc("annual_ctc", 10000000.01, policy, profile, "2026-10"),
    ).toThrow(/1,00,00,000|1 crore/i);
    expect(() =>
      quoteCtc("monthly_gross", 1000, policy, profile, "2026-10"),
    ).toThrow(/minimum wage/);
    expect(() =>
      quoteCtc("annual_ctc", 10000, policy, profile, "2026-10"),
    ).toThrow(/minimum wages/);
    expect(() =>
      quoteCtc("monthly_net", 850000, policy, profile, "2026-10"),
    ).toThrow(/1 crore/i);
    expect(() =>
      quoteCtc("monthly_gross", 15000, policy, profile, "2027-10"),
    ).toThrow(/year/);
    expect(() =>
      taxProfileSchema.parse({ ...profile, pfCovered: undefined }),
    ).toThrow();
  });
  it("uses actual year-to-date income and tax, with one remaining month in March", () => {
    const result = calculateCtcMonth(
      100000,
      policy,
      profile,
      "2027-03",
      31,
      31,
      {
        gross: 1800000,
        tds: 150000,
        employeePf: 33000,
        professionalTax: 2200,
        hraExemption: 0,
      },
    );
    expect(result.remainingMonths).toBe(1);
    expect(result.selected.annualGross).toBe(1900000);
    expect(result.selected.monthlyTds).toBe(
      Math.max(0, result.selected.annualTax - 150000),
    );
  });
  it("computes individual deductions in partial and zero-pay months", () => {
    const part = calculateCtcMonth(100000, policy, profile, "2026-10", 31, 13),
      full = calculateCtcMonth(100000, policy, profile, "2026-10", 31, 31);
    expect(part.cost.professionalTax).toBe(200);
    expect(part.cost.professionalTax).not.toBe(
      (full.cost.professionalTax * 13) / 31,
    );
    expect(part.cost.employeePf).toBe(Math.round(((25000 * 13) / 31) * 0.12));
    expect(
      calculateCtcMonth(100000, policy, profile, "2026-10", 31, 0).selected.net,
    ).toBe(0);
  });
  it("retains ESI through an approved contribution period and changes PT in February", () => {
    expect(
      monthCosts(
        100000,
        policy,
        { ...profile, esiContinueUntil: "2027-03-31" },
        "2026-12",
        31,
        31,
      ).employeeEsi,
    ).toBeGreaterThan(0);
    expect(
      monthCosts(100000, policy, profile, "2026-12", 31, 31).employeeEsi,
    ).toBe(0);
    const ka = {
      ...policy,
      ptBands: [{ above: 25000, monthly: 200, february: 300 }],
    };
    expect(
      monthCosts(100000, ka, profile, "2027-02", 28, 28).professionalTax,
    ).toBe(300);
  });
  it("allows approved old-regime exemptions only, without double-counting employee PF", () => {
    const p = {
      ...profile,
      regime: "old_regime" as const,
      old80C: 150000,
      rentMonthly: 30000,
      old80DSelf: 25000,
    };
    const r = calculateCtcMonth(150000, policy, p, "2026-04", 30, 30);
    expect(r.selected.approvedDeductions).toBe(175000);
    expect(r.selected.salaryExemptions).toBeGreaterThan(0);
    expect(r.comparison.new_regime.approvedDeductions).toBe(0);
    expect(r.comparison.new_regime.salaryExemptions).toBe(0);
  });
  it("flags special-rate income and applies surcharge marginal relief above 50 lakh", () => {
    expect(() =>
      calculateCtcMonth(
        100000,
        policy,
        { ...profile, specialRateIncome: true },
        "2026-10",
        31,
        31,
      ),
    ).toThrow(/Special-rate/);
    const base = annualIncomeTax(5000000, "new_regime"),
      over = annualIncomeTax(5000010, "new_regime");
    expect(over.surcharge).toBeGreaterThan(0);
    expect(over.annualTax - base.annualTax).toBeLessThanOrEqual(20);
  });
});
