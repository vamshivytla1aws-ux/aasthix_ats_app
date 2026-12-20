import type { PackageReview, SalaryComponent } from "./types";
import { query } from "@/lib/db";
import { maskPayrollId } from "@/lib/hrms/payslipDetails";

export type EmployeeSalaryOverview = {
  structure: {
    id: number;
    ctc_annual: number;
    effective_from: string;
    mode: "Reviewed CTC" | "Reviewed package" | "Agreed offer" | "Automatic calculation";
    employer_pf: number | null;
    employer_costs?: Record<string,number> | null;
    pan: string | null;
    uan_number: string | null;
    pf_number: string | null;
    bank_account_number: string | null;
  };
  components: SalaryComponent[];
};

export function employeeSalaryOverview(data: { structure: Record<string, unknown>; components: SalaryComponent[] }): EmployeeSalaryOverview {
  const { structure, components } = data;
  const review = structure.package_review as PackageReview | null;
  return { structure: {
    id: Number(structure.id),
    ctc_annual: Number(structure.ctc_annual),
    effective_from: (structure.effective_from instanceof Date ? structure.effective_from.toISOString() : String(structure.effective_from ?? "")).slice(0, 10),
    mode: structure.payroll_package ? "Reviewed CTC" : review ? "Reviewed package" : structure.agreed_breakup ? "Agreed offer" : "Automatic calculation",
    employer_pf: (structure.payroll_package as any)?.quote?.cost?.benefits?.employerPf ?? review?.employerPf ?? null,
    employer_costs: (structure.payroll_package as any)?.quote?.cost?.benefits ?? null,
    pan: maskPayrollId(structure.pan),
    uan_number: maskPayrollId(structure.uan_number),
    pf_number: maskPayrollId(structure.pf_number),
    bank_account_number: maskPayrollId(structure.bank_account_number),
  }, components };
}

export async function selfServiceSalaryOverview(employeeId: number, data: Parameters<typeof employeeSalaryOverview>[0]) {
  const overview = employeeSalaryOverview(data);
  const result = await query("SELECT to_jsonb(u)->'payslip_details' AS details FROM users u WHERE id = $1", [employeeId]);
  const own = result.rows[0]?.details;
  if (own) {
    if (own.bankAccountNumber != null) overview.structure.bank_account_number = maskPayrollId(own.bankAccountNumber);
    if (own.pan != null) overview.structure.pan = maskPayrollId(own.pan);
    if (own.uanNumber != null) overview.structure.uan_number = maskPayrollId(own.uanNumber);
    if (own.pfNumber != null) overview.structure.pf_number = maskPayrollId(own.pfNumber);
  }
  return overview;
}
