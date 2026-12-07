import { it, expect } from "vitest";
import {
  companyBlockers,
  companyFactsSchema,
  managedPolicy,
  managedProfile,
  minimumWageIssues,
  simpleInputSchema,
} from "@/lib/salary/simpleRules";
import { quoteCtc } from "@/lib/salary/ctcCalculator";
const facts = {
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
it("names the incorrect wage fields for May without rejecting saved draft facts", () => {
  const saved = companyFactsSchema.parse({
    ...facts,
    minimumWage: 15000,
    wageCategory: "10000",
    minimumFrom: "2026-06",
    minimumReference: "",
  });
  const issues = minimumWageIssues(saved, "2026-05");
  expect(issues.map((issue) => issue.field)).toEqual([
    "wageCategory",
    "minimumFrom",
    "minimumReference",
  ]);
  expect(issues[0].message).toMatch(/10000.*amount or code/);
  expect(issues[1].message).toMatch(/2026-06.*after salary month 2026-05/);
  expect(companyBlockers(saved, "2026-05")).toEqual(
    issues.map((issue) => issue.message),
  );
  // Correcting one field must leave the other prerequisites visible.
  expect(
    minimumWageIssues(
      { ...saved, wageCategory: "Synthetic role" },
      "2026-05",
    ).map((issue) => issue.field),
  ).toEqual(["minimumFrom", "minimumReference"]);
  expect(minimumWageIssues(facts, "2026-12")).toEqual([]);
  expect(minimumWageIssues(facts, "2027-04")[0]).toMatchObject({
    field: "minimumThrough",
  });
});
it("uses maintained Telangana PT and dated PF rules without pretending unknown company facts are confirmed", () => {
  expect(companyBlockers(undefined, "2026-12")).toHaveLength(1);
  expect(
    companyBlockers({ ...facts, highestHeadcount: null }, "2026-12").join(" "),
  ).toMatch(/highest/);
  expect(
    companyBlockers({ ...facts, highestHeadcount: 10 }, "2026-12").join(" "),
  ).toMatch(/ESI/);
  expect(
    companyBlockers({ ...facts, minimumWage: null }, "2026-12").join(" "),
  ).toMatch(/minimum wage/);
  expect(managedPolicy(facts, "2026-08").pfCeiling).toBe(15000);
  expect(managedPolicy(facts, "2026-12").pfCeiling).toBe(25000);
  expect(companyBlockers(facts, "2026-09").join(" ")).toMatch(/September/);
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
      amount: 3000000.01,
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
  const p = managedPolicy(f, "2026-12"),
    e = managedProfile(f, "2026-12");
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
