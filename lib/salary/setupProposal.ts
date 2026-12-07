import type { PackageBasis } from "./ctcTypes";

type SavedSalary = {
  id: number;
  effective_from: string;
  payroll_package?: {
    basis: PackageBasis;
    amount: number;
    pfEnabled?: boolean;
  } | null;
  pan?: string | null;
  bank_account_number?: string | null;
  uan_number?: string | null;
  pf_number?: string | null;
};
type Draft = {
  id: number;
  input: {
    month: string;
    basis: PackageBasis;
    amount: number;
    pfEnabled?: boolean;
    identifiers?: Record<string, string>;
  };
};

/** An approved package takes priority over an older draft. A future package is only a proposal. */
export function salarySetupProposal(
  history: SavedSalary[],
  drafts: Draft[],
  month: string,
  confirmedPf?: boolean,
) {
  const approved = history
    .filter((h) => h.payroll_package && Number(h.payroll_package.amount) > 0)
    .sort(
      (a, b) => b.effective_from.localeCompare(a.effective_from) || b.id - a.id,
    );
  const applicable = approved.find(
    (h) => h.effective_from.slice(0, 7) <= month,
  );
  const future = [...approved].sort(
    (a, b) => a.effective_from.localeCompare(b.effective_from) || b.id - a.id,
  )[0];
  const salary = applicable ?? future;
  if (salary?.payroll_package)
    return {
      source: "approved" as const,
      id: salary.id,
      sourceMonth: salary.effective_from.slice(0, 7),
      input: {
        basis: salary.payroll_package.basis,
        amount: Number(salary.payroll_package.amount),
        pfEnabled: confirmedPf ?? salary.payroll_package.pfEnabled,
        identifiers: {
          pan: salary.pan ?? "",
          bankAccountNumber: salary.bank_account_number ?? "",
          uanNumber: salary.uan_number ?? "",
          pfNumber: salary.pf_number ?? "",
        },
      },
    };
  const draft = [...drafts]
    .filter((d) => d.input.month <= month)
    .sort(
      (a, b) => b.input.month.localeCompare(a.input.month) || b.id - a.id,
    )[0];
  return draft
    ? {
        source: "draft" as const,
        id: draft.id,
        sourceMonth: draft.input.month,
        input: draft.input,
      }
    : null;
}
