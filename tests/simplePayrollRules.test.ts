import { it, expect } from "vitest";
import {
  companyBlockers,
  companyFactsSchema,
  managedPolicy,
  managedProfile,
  simpleInputSchema,
} from "@/lib/salary/simpleRules";
import { policySchema } from "@/lib/salary/ctcTypes";
import { quoteCtc } from "@/lib/salary/ctcCalculator";
const facts = {
  salaryWorkflowVersion: 2 as const,
  state: "TG" as const,
  city: "Staging city",
  headcount: 6,
  highestHeadcount: 6,
  pfRegistered: true,
  esiRegistered: false,
  ordinaryOffice: true,
  minimumWage: 1000,
  wageCategory: "Synthetic test category",
  minimumFrom: "2026-10",
  minimumThrough: "2027-03",
  minimumReference: "Synthetic test fixture; not a statutory wage rate",
};
it("retains old wage fields without requiring them or claiming a verified minimum wage", () => {
  const saved = companyFactsSchema.parse({
    ...facts,
    wageCategory: "10000",
    minimumFrom: "2026-06",
    minimumReference: "",
  });
  expect(companyBlockers(saved, "2026-05")).toEqual([]);
  const p = managedPolicy(saved, "2026-05");
  const e = { ...managedProfile(saved, "2026-05"), pfCovered: false };
  expect(p).toMatchObject({
    minimumWageCheck: "not_performed",
    minimumMonthlyWage: null,
    adjustBasicForMinimumWage: false,
  });
  expect(e.minimumWageConfirmed).toBe(false);
  const q = quoteCtc("monthly_gross", 15150, p, e, "2026-05");
  expect(q.selected.net).toBe(15000);
  expect(q.assumptions.join(" ")).toMatch(/verification is not performed/);
  expect(() =>
    policySchema.parse({ ...p, minimumWageCheck: "configured" }),
  ).toThrow();
  expect(() =>
    policySchema.parse({ ...p, minimumMonthlyWage: 15000 }),
  ).toThrow();
});
it("uses maintained Telangana PT and dated PF rules without pretending unknown company facts are confirmed", () => {
  expect(companyBlockers(undefined, "2026-12")).toHaveLength(1);
  expect(
    companyBlockers({ ...facts, highestHeadcount: null }, "2026-12").join(" "),
  ).toMatch(/highest/);
  expect(
    companyBlockers({ ...facts, highestHeadcount: 10 }, "2026-12").join(" "),
  ).toMatch(/ESI/);
  expect(companyBlockers({ ...facts, minimumWage: null }, "2026-12")).toEqual(
    [],
  );
  expect(managedPolicy(facts, "2026-08").pfCeiling).toBe(15000);
  expect(managedPolicy(facts, "2026-12").pfCeiling).toBe(25000);
  expect(companyBlockers(facts, "2026-09")).toEqual([]);
  expect(managedPolicy(facts, "2026-09").transitionApproved).toBe(false);
  const p = managedPolicy(facts, "2026-12"),
    e = managedProfile(facts, "2026-12");
  expect(
    quoteCtc("monthly_gross", 15000, p, e, "2026-12").cost.professionalTax,
  ).toBe(0);
  expect(
    quoteCtc("monthly_gross", 20000, p, e, "2026-12").cost.professionalTax,
  ).toBe(150);
  expect(
    quoteCtc("monthly_gross", 20001, p, e, "2026-12").cost.professionalTax,
  ).toBe(200);
});
it("validates custom money, statutory facts and the annual budget limit", () => {
  expect(() =>
    companyFactsSchema.parse({ ...facts, highestHeadcount: 5 }),
  ).toThrow();
  expect(() =>
    simpleInputSchema.parse({
      employeeId: 2,
      month: "2026-12",
      basis: "annual_ctc",
      amount: 10000000.01,
    }),
  ).toThrow();
  expect(() =>
    simpleInputSchema.parse({
      employeeId: 2,
      month: "2026-12",
      basis: "monthly_gross",
      amount: 15000.001,
    }),
  ).toThrow();
  expect(
    companyBlockers(
      { ...facts, highestHeadcount: 20, esiRegistered: true },
      "2026-12",
    ).join(" "),
  ).toMatch(/bonus/);
});
it("adjusts proposed components within gross instead of unnecessarily increasing salary to meet a wage floor", () => {
  const f = { ...facts, minimumWage: 16000 };
  const p = policySchema.parse({
      ...managedPolicy(f, "2026-12"),
      minimumWageCheck: "configured",
      minimumMonthlyWage: 16000,
      adjustBasicForMinimumWage: true,
    }),
    e = { ...managedProfile(f, "2026-12"), minimumWageConfirmed: true };
  const q = quoteCtc("monthly_gross", 20000, p, e, "2026-12");
  expect(q.grossMonthly).toBe(20000);
  expect(q.cost.basic).toBe(16000);
  expect(q.cost.hra).toBe(4000);
  expect(q.cost.allowance).toBe(0);
  expect(q.cost.employeePf).toBe(1920);
  expect(q.selected.net).toBe(17930);
  expect(q.assumptions.join(" ")).toMatch(/adjusted/);
  expect(() => quoteCtc("monthly_gross", 15000, p, e, "2026-12")).toThrow(
    /minimum wage/,
  );
  expect(() => quoteCtc("annual_ctc", 180000, p, e, "2026-12")).toThrow(
    /budget/,
  );
});
