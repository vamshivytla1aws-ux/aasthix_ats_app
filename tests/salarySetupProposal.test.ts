import { expect, it } from "vitest";
import { salarySetupProposal } from "@/lib/salary/setupProposal";

const december = {
  id: 13,
  effective_from: "2026-12-01",
  payroll_package: { basis: "monthly_gross" as const, amount: 15150 },
  pan: "ABCDE1234F",
  bank_account_number: "001234567890",
};
const draft = {
  id: 2,
  input: {
    month: "2026-05",
    basis: "monthly_gross" as const,
    amount: 15000,
    pfEnabled: false,
  },
};
it("uses the approved December package as an explicit May proposal instead of the older May draft", () => {
  expect(
    salarySetupProposal([december], [draft], "2026-05", false),
  ).toMatchObject({
    source: "approved",
    sourceMonth: "2026-12",
    input: {
      basis: "monthly_gross",
      amount: 15150,
      pfEnabled: false,
      identifiers: { pan: "ABCDE1234F", bankAccountNumber: "001234567890" },
    },
  });
});
it("reuses the applicable saved salary for later months and preserves later revisions", () => {
  const may = {
    ...december,
    id: 14,
    effective_from: "2026-05-01",
    payroll_package: { ...december.payroll_package, amount: 14000 },
  };
  expect(salarySetupProposal([december, may], [draft], "2026-06")?.id).toBe(14);
  expect(salarySetupProposal([december, may], [draft], "2026-12")?.id).toBe(13);
  expect(salarySetupProposal([], [draft], "2026-06")?.source).toBe("draft");
  expect(salarySetupProposal([], [draft], "2026-04")).toBeNull();
});
