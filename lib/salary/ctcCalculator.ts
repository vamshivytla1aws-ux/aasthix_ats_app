import { amountToRupeesWords } from "./numberToWords";
import {
  fiscalYear,
  round,
  validateMonth,
  type PayrollPolicy,
  type TaxProfile,
  type PackageBasis,
} from "./ctcTypes";
import type { SalaryCalcResult, SalaryComponent } from "./types";
export const MAX_CTC = 10_000_000;
export const TAX_VERSION = "india-salary-2025-2026-v1";
export function annualIncomeTax(
  income: number,
  regime: TaxProfile["regime"],
  resident = true,
  age = 30,
) {
  const taxable = Math.max(0, Math.round(income / 10) * 10);
  const basic = (n: number) => {
    const bands =
      regime === "new_regime"
        ? [
            [400000, 0],
            [800000, 0.05],
            [1200000, 0.1],
            [1600000, 0.15],
            [2000000, 0.2],
            [2400000, 0.25],
            [Infinity, 0.3],
          ]
        : [
            [
              resident && age >= 80
                ? 500000
                : resident && age >= 60
                  ? 300000
                  : 250000,
              0,
            ],
            [500000, 0.05],
            [1000000, 0.2],
            [Infinity, 0.3],
          ];
    let lower = 0,
      tax = 0;
    for (const [upper, rate] of bands) {
      tax += Math.max(0, Math.min(n, upper) - lower) * rate;
      lower = upper;
    }
    return tax;
  };
  let tax = basic(taxable),
    rebate = 0,
    marginalRelief = 0;
  if (resident) {
    if (regime === "old_regime" && taxable <= 500000)
      rebate = Math.min(12500, tax);
    if (regime === "new_regime") {
      if (taxable <= 1200000) rebate = Math.min(60000, tax);
      else marginalRelief = Math.max(0, tax - (taxable - 1200000));
    }
  }
  tax -= rebate + marginalRelief;
  const surchargeRate =
    taxable > 50000000
      ? regime === "new_regime"
        ? 0.25
        : 0.37
      : taxable > 20000000
        ? 0.25
        : taxable > 10000000
          ? 0.15
          : taxable > 5000000
            ? 0.1
            : 0;
  let surcharge = tax * surchargeRate;
  if (surchargeRate) {
    const threshold =
      taxable > 50000000 && regime === "old_regime"
        ? 50000000
        : taxable > 20000000
          ? 20000000
          : taxable > 10000000
            ? 10000000
            : 5000000;
    const priorRate =
      threshold === 5000000
        ? 0
        : threshold === 10000000
          ? 0.1
          : threshold === 20000000
            ? 0.15
            : 0.25;
    surcharge = Math.min(
      surcharge,
      Math.max(
        0,
        basic(threshold) * (1 + priorRate) + (taxable - threshold) - tax,
      ),
    );
  }
  const cess = (tax + surcharge) * 0.04;
  return {
    taxableIncome: taxable,
    slabTax: round(basic(taxable)),
    rebate: round(rebate),
    marginalRelief: round(marginalRelief),
    surcharge: round(surcharge),
    cess: round(cess),
    annualTax: Math.round((tax + surcharge + cess) / 10) * 10,
  };
}
export type Ytd = {
  gross: number;
  tds: number;
  employeePf: number;
  professionalTax: number;
  hraExemption: number;
  futureGross?: number;
  futurePf?: number;
  futurePt?: number;
  futureHra?: number;
  futureDefaultMonths?: number;
  futureDefaultDates?: string[];
};
const emptyYtd: Ytd = {
  gross: 0,
  tds: 0,
  employeePf: 0,
  professionalTax: 0,
  hraExemption: 0,
};
function contribution(v: number, mode: string) {
  return mode === "rupee"
    ? Math.round(v)
    : mode === "ceil_rupee"
      ? Math.ceil(round(v))
      : round(v);
}
export function monthCosts(
  gross: number,
  policy: PayrollPolicy,
  profile: TaxProfile,
  month: string,
  days: number,
  paid: number,
  checkMinimum = true,
) {
  const minimumWage =
    policy.minimumWageCheck === "not_performed"
      ? null
      : policy.minimumMonthlyWage;
  if (checkMinimum && minimumWage !== null && !profile.minimumWageConfirmed)
    throw new Error(
      "Confirm the minimum wage for the configured company policy.",
    );
  const ratio = paid / days,
    basic = round(
      policy.adjustBasicForMinimumWage && minimumWage !== null
        ? Math.max(
            (gross * policy.basicPercent) / 100,
            Math.min(gross, minimumWage),
          )
        : (gross * policy.basicPercent) / 100,
    ),
    hra = round(
      policy.adjustBasicForMinimumWage && minimumWage !== null
        ? Math.min((basic * policy.hraPercentOfBasic) / 100, gross - basic)
        : (basic * policy.hraPercentOfBasic) / 100,
    ),
    allowance = round(gross - basic - hra);
  if (allowance < 0)
    throw new Error(
      "Basic and HRA exceed cash gross. Review the company split.",
    );
  if (checkMinimum && minimumWage !== null && gross < minimumWage)
    throw new Error(
      `Cash gross must meet the verified monthly minimum wage of ₹${policy.minimumMonthlyWage}.`,
    );
  const bonus = profile.bonusCovered ? policy.bonusMonthly : 0;
  let wages = basic,
    employerPf = 0;
  for (let i = 0; i < 100; i++) {
    employerPf = profile.pfCovered
      ? (Math.min(wages, policy.pfCeiling) * policy.employerPfPercent) / 100
      : 0;
    const next = Math.max(
      basic,
      ((gross +
        (policy.includeEmployerPfInWages ? employerPf : 0) +
        (policy.includeBonusInWages ? bonus : 0)) *
        policy.wageFloorPercent) /
        100,
    );
    if (Math.abs(next - wages) < 0.000001) {
      wages = next;
      break;
    }
    wages = next;
    if (i === 99)
      throw new Error(
        "Statutory wage calculation did not converge. Review policy.",
      );
  }
  const minimumBase =
    policy.minimumWageBasis === "basic_da"
      ? basic
      : policy.minimumWageBasis === "statutory"
        ? wages
        : gross;
  if (checkMinimum && minimumWage !== null && round(minimumBase) < minimumWage)
    throw new Error(
      `Salary must meet the verified monthly minimum wage of ₹${policy.minimumMonthlyWage} on the ${policy.minimumWageBasis} basis.`,
    );
  const pfBase = Math.min(
    wages * ratio,
    policy.pfCeiling *
      (policy.pfCapProration === "paid_calendar_days" ? ratio : 1),
  );
  employerPf = profile.pfCovered
    ? contribution((pfBase * policy.employerPfPercent) / 100, policy.pfRound)
    : 0;
  const employeePf = profile.pfCovered
    ? contribution((pfBase * policy.employeePfPercent) / 100, policy.pfRound)
    : 0;
  const esiBase = policy.esiWageBasis === "cash_gross" ? gross : wages;
  const esiActive =
    profile.esiCovered &&
    (esiBase <= policy.esiCeiling ||
      Boolean(
        profile.esiContinueUntil && profile.esiContinueUntil >= month + "-01",
      ));
  const employeeEsi = esiActive
    ? contribution(
        (esiBase * ratio * policy.employeeEsiPercent) / 100,
        policy.esiRound,
      )
    : 0;
  const employerEsi = esiActive
    ? contribution(
        (esiBase * ratio * policy.employerEsiPercent) / 100,
        policy.esiRound,
      )
    : 0;
  const earnedGross = round(gross * ratio);
  const band = [...policy.ptBands]
    .sort((a, b) => b.above - a.above)
    .find((b) => earnedGross > b.above);
  const pt =
    earnedGross === 0
      ? 0
      : band
        ? Number(month.slice(5)) === 2
          ? (band.february ?? band.monthly)
          : band.monthly
        : 0;
  const benefits = {
    employerPf,
    employerEsi,
    gratuity: profile.gratuityCovered
      ? round(((wages * policy.gratuityMonthlyPercent) / 100) * ratio)
      : 0,
    bonus: round(bonus * ratio),
    insurance: policy.insuranceMonthly,
    otherEmployer: policy.otherEmployerMonthly,
  };
  const totalEmployer = round(
    Object.values(benefits).reduce((s, v) => s + v, 0),
  );
  return {
    gross: earnedGross,
    basic: round(basic * ratio),
    hra: round(hra * ratio),
    allowance: round(earnedGross - round(basic * ratio) - round(hra * ratio)),
    statutoryWages: round(wages * ratio),
    employeePf,
    employeeEsi,
    professionalTax: pt,
    benefits,
    totalEmployer,
    companyCost: round(earnedGross + totalEmployer),
  };
}
export function calculateCtcMonth(
  gross: number,
  policy: PayrollPolicy,
  profile: TaxProfile,
  month: string,
  days: number,
  paid: number,
  ytd: Ytd = emptyYtd,
) {
  validateMonth(month);
  if (!["FY 2025-26", "FY 2026-27"].includes(fiscalYear(month)))
    throw new Error("Tax rules for this financial year need review.");
  if (profile.specialRateIncome)
    throw new Error(
      "Special-rate income requires a verified CA calculation before automatic payroll.",
    );
  if (
    profile.old80DSelf > (profile.medicalSelfSenior ? 50000 : 25000) ||
    profile.old80DParents > (profile.medicalParentsSenior ? 50000 : 25000)
  )
    throw new Error(
      "Medical insurance deductions exceed the verified insured-age limits.",
    );
  if (
    !Number.isFinite(gross) ||
    gross <= 0 ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 31 ||
    !Number.isFinite(paid) ||
    paid < 0 ||
    paid > days
  )
    throw new Error("Check salary and confirmed payable days.");
  const cost = monthCosts(gross, policy, profile, month, days, paid);
  const full = monthCosts(gross, policy, profile, month, days, days);
  const remaining = 12 - ((Number(month.slice(5)) + 8) % 12);
  const hraExemption = round(
    Math.max(
      0,
      Math.min(
        cost.hra,
        profile.rentMonthly - cost.basic * 0.1,
        cost.basic * (profile.hraMetro ? 0.5 : 0.4),
      ),
    ),
  );
  const fullHra = round(
    Math.max(
      0,
      Math.min(
        full.hra,
        profile.rentMonthly - full.basic * 0.1,
        full.basic * (profile.hraMetro ? 0.5 : 0.4),
      ),
    ),
  );
  const defaultMonths = ytd.futureDefaultMonths ?? remaining - 1;
  const projectedCosts = ytd.futureDefaultDates?.map((m) =>
    monthCosts(gross, policy, profile, m, 30, 30),
  );
  const projectedPf =
    projectedCosts?.reduce((s, c) => s + c.employeePf, 0) ??
    full.employeePf * defaultMonths;
  const projectedPt =
    projectedCosts?.reduce((s, c) => s + c.professionalTax, 0) ??
    full.professionalTax * defaultMonths;
  const annualGross = round(
    ytd.gross +
      profile.previousSalary +
      cost.gross +
      (ytd.futureGross ?? 0) +
      full.gross * defaultMonths +
      profile.remainingTaxableBonus,
  );
  const results = Object.fromEntries(
    (["new_regime", "old_regime"] as const).map((regime) => {
      const pfTotal =
        profile.previousEmployeePf +
        ytd.employeePf +
        cost.employeePf +
        (ytd.futurePf ?? 0) +
        projectedPf;
      const deductions =
        regime === "old_regime"
          ? Math.min(150000, profile.old80C + pfTotal) +
            Math.min(
              profile.old80DSelf,
              profile.medicalSelfSenior ? 50000 : 25000,
            ) +
            Math.min(
              profile.old80DParents,
              profile.medicalParentsSenior ? 50000 : 25000,
            ) +
            profile.oldNpsSelf +
            profile.oldOtherDeductions +
            profile.housePropertyLoss
          : 0;
      const exemption =
        regime === "old_regime"
          ? ytd.hraExemption +
            hraExemption +
            (ytd.futureHra ?? 0) +
            fullHra * defaultMonths +
            ytd.professionalTax +
            cost.professionalTax +
            (ytd.futurePt ?? 0) +
            projectedPt
          : 0;
      const taxableBeforeRounding = Math.max(
        0,
        annualGross -
          (regime === "old_regime" ? profile.previousExemptions : 0) +
          profile.otherOrdinaryIncome -
          (regime === "new_regime" ? 75000 : 50000) -
          deductions -
          exemption,
      );
      const tax = annualIncomeTax(
        taxableBeforeRounding,
        regime,
        profile.resident,
        profile.ageAtYearEnd,
      );
      const balanceTax = Math.max(
        0,
        tax.annualTax - ytd.tds - profile.previousTds,
      );
      const monthlyTds = cost.gross > 0 ? round(balanceTax / remaining) : 0;
      return [
        regime,
        {
          ...tax,
          standardDeduction: regime === "new_regime" ? 75000 : 50000,
          annualGross,
          approvedDeductions: round(deductions),
          salaryExemptions: round(exemption),
          balanceTax: round(balanceTax),
          monthlyTds,
          net: round(
            cost.gross -
              cost.employeePf -
              cost.employeeEsi -
              cost.professionalTax -
              monthlyTds -
              profile.additionalEmployeeDeduction,
          ),
        },
      ];
    }),
  ) as Record<
    TaxProfile["regime"],
    ReturnType<typeof annualIncomeTax> & {
      standardDeduction: number;
      annualGross: number;
      approvedDeductions: number;
      salaryExemptions: number;
      balanceTax: number;
      monthlyTds: number;
      net: number;
    }
  >;
  const selected = results[profile.regime];
  if (selected.net < 0)
    throw new Error(
      "Deductions exceed this month’s earnings. Review withholding and deductions.",
    );
  return {
    cost,
    comparison: results,
    selected,
    month,
    days,
    paid,
    hraExemption,
    remainingMonths: remaining,
    taxVersion: TAX_VERSION,
  };
}
export function quoteCtc(
  basis: PackageBasis,
  amount: number,
  policy: PayrollPolicy,
  profile: TaxProfile,
  month: string,
  ytd: Ytd = emptyYtd,
) {
  if (
    !["annual_ctc", "monthly_ctc", "monthly_gross", "monthly_net"].includes(
      basis,
    ) ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    Math.abs(round(amount) - amount) > 0.000001
  )
    throw new Error("Enter a positive amount with at most two decimals.");
  const evaluate = (gross: number) =>
    calculateCtcMonth(gross, policy, profile, month, 30, 30, ytd);
  const costAt = (g: number) =>
    monthCosts(g, policy, profile, month, 30, 30).companyCost * 12;
  const minimumBase = (g: number) => {
    const c = monthCosts(g, policy, profile, month, 30, 30, false);
    return policy.minimumWageBasis === "basic_da"
      ? c.basic
      : policy.minimumWageBasis === "statutory"
        ? c.statutoryWages
        : g;
  };
  const minimumWage =
    policy.minimumWageCheck === "not_performed"
      ? null
      : policy.minimumMonthlyWage;
  let minimumGross = minimumWage ?? 0.01;
  if (minimumWage !== null && minimumBase(minimumGross) < minimumWage) {
    let lo = minimumGross,
      hi = MAX_CTC / 12;
    if (minimumBase(hi) < minimumWage)
      throw new Error("This package cannot meet the verified minimum wage.");
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (minimumBase(mid) < minimumWage) lo = mid;
      else hi = mid;
    }
    minimumGross = Math.ceil(hi * 100) / 100;
  }
  let gross = amount;
  const budget = basis === "monthly_ctc" ? round(amount * 12) : amount;
  if (basis === "annual_ctc" || basis === "monthly_ctc") {
    if (budget > MAX_CTC)
      throw new Error("New packages are limited to ₹1,00,00,000 annual CTC.");
    let lo = minimumGross,
      hi = budget / 12;
    if (hi < lo || costAt(lo) > budget + 0.01)
      throw new Error(
        "This budget cannot meet minimum wages and required employer costs. Increase the approved CTC.",
      );
    for (let i = 0; i < 60; i++) {
      const m = (lo + hi) / 2;
      if (costAt(m) > budget) hi = m;
      else lo = m;
    }
    gross = Math.floor(lo * 100 + 0.00001) / 100;
  } else if (basis === "monthly_net") {
    // Enumerate contribution/tax discontinuities, then solve each monotonic interval.
    const max = MAX_CTC / 12;
    const points = new Set<number>([minimumGross, max]);
    for (const threshold of [
      policy.esiCeiling,
      ...policy.ptBands.map((b) => b.above),
    ])
      for (const p of [
        threshold,
        threshold * 2,
        threshold / Math.max(0.01, policy.basicPercent / 100),
      ])
        for (const delta of [-0.02, 0, 0.02])
          if (p + delta > minimumGross && p + delta < max)
            points.add(p + delta);
    // A bounded grid also isolates wage-floor and tax-rounding steps.
    for (let g = minimumGross; g < max; g += 250) points.add(g);
    const sorted = Array.from(points).sort((a, b) => a - b);
    let best = Infinity;
    const net = (g: number) => {
      try {
        return evaluate(g).selected.net;
      } catch {
        return -Infinity;
      }
    };
    for (let i = 0; i < sorted.length; i++) {
      if (net(sorted[i]) >= amount) {
        best = Math.min(best, sorted[i]);
        continue;
      }
      if (i + 1 === sorted.length || net(sorted[i + 1]) < amount) continue;
      let lo = sorted[i],
        hi = sorted[i + 1];
      for (let j = 0; j < 35; j++) {
        const mid = (lo + hi) / 2;
        if (net(mid) >= amount) hi = mid;
        else lo = mid;
      }
      best = Math.min(best, hi);
    }
    if (!Number.isFinite(best))
      throw new Error("This take-home cannot be achieved within ₹1 crore CTC.");
    gross = Math.ceil(best * 100 - 0.000001) / 100;
  }
  const result = evaluate(round(gross));
  const ctcAnnual =
    basis === "annual_ctc" || basis === "monthly_ctc"
      ? budget
      : round(result.cost.companyCost * 12);
  if (ctcAnnual > MAX_CTC + 0.01)
    throw new Error("The resulting annual company cost exceeds ₹1 crore.");
  return {
    ...result,
    basis,
    inputAmount: amount,
    grossMonthly: round(gross),
    ctcAnnual,
    budgetRoundingReserve: round(ctcAnnual - result.cost.companyCost * 12),
    takeHomeDifference:
      basis === "monthly_net" ? round(result.selected.net - amount) : null,
    assumptions: [
      ...(policy.minimumWageCheck === "not_performed"
        ? [
            "Minimum-wage verification is not performed in this salary workflow.",
          ]
        : []),
      ...(policy.adjustBasicForMinimumWage &&
      (result.cost.basic > (gross * policy.basicPercent) / 100 + 0.01 ||
        result.cost.hra <
          (result.cost.basic * policy.hraPercentOfBasic) / 100 - 0.01)
        ? [
            "Basic and HRA were adjusted within the gross salary to meet the confirmed wage floor. Review the proposed components before approval.",
          ]
        : []),
      "Take-home reflects the selected salary month and recorded tax-year facts.",
      "Gratuity and bonus provisions are employer costs, not monthly cash earnings.",
      "Shared establishment overhead is outside the employee package.",
    ],
  };
}
export function toSalaryCalculation(
  result: ReturnType<typeof calculateCtcMonth>,
  ctcAnnual: number,
): SalaryCalcResult {
  const component = (
    key: string,
    name: string,
    amount: number,
    type: SalaryComponent["type"],
    sortOrder: number,
  ): SalaryComponent => ({
    key,
    name,
    type,
    monthly: amount,
    annual: round(amount * 12),
    amountForMonth: amount,
    sortOrder,
  });
  const earnings = [
    component("basic", "Basic Salary", result.cost.basic, "earning", 10),
    component("hra", "HRA", result.cost.hra, "earning", 20),
    component(
      "other_allowance",
      "Remaining Allowance",
      result.cost.allowance,
      "earning",
      30,
    ),
  ];
  const deductions = [
    component(
      "employee_pf",
      "Employee PF",
      result.cost.employeePf,
      "deduction",
      110,
    ),
    component("esi", "Employee ESI", result.cost.employeeEsi, "deduction", 120),
    component(
      "professional_tax",
      "Professional Tax",
      result.cost.professionalTax,
      "deduction",
      130,
    ),
    component("tds", "TDS", result.selected.monthlyTds, "deduction", 140),
  ];
  const residual = round(
    result.cost.gross -
      result.selected.net -
      deductions.reduce((s, d) => s + d.monthly, 0),
  );
  if (residual)
    deductions.push(
      component(
        "approved_deduction",
        "Approved deduction",
        residual,
        "deduction",
        150,
      ),
    );
  return {
    earningsAnnual: earnings,
    deductionsAnnual: deductions.filter(
      (c) => c.key !== "employee_pf" || c.amountForMonth !== 0,
    ),
    grossMonthlySalary: result.cost.gross,
    totalMonthlyDeductions: round(result.cost.gross - result.selected.net),
    netMonthlySalary: result.selected.net,
    defined_work_days: result.days,
    day_wise_ctc: round(ctcAnnual / 12 / result.days),
    payable_days: result.paid,
    prorated_monthly_ctc: result.cost.companyCost,
    taxableIncome: result.selected.taxableIncome,
    annualTax: result.selected.annualTax,
    monthlyTds: result.selected.monthlyTds,
    netSalaryInWords: amountToRupeesWords(result.selected.net),
    summary: {
      ctcAnnual,
      grossAnnualTaxableSalary: result.selected.annualGross,
      totalEarningsAnnual: result.selected.annualGross,
      totalDeductionsAnnual: round(
        (result.cost.gross - result.selected.net) * 12,
      ),
    },
  };
}
