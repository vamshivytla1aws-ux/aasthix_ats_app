export const PAYSLIP_DETAIL_FIELDS = [
  { key: "bankName", label: "Bank name", pattern: /^[A-Za-z0-9 .,&()-]{2,80}$/, error: "Enter a valid bank name (2 to 80 characters)." },
  { key: "ifscCode", label: "IFSC code", pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/, error: "Enter a valid 11-character IFSC code (e.g., HDFC0001234)." },
  { key: "bankAccountNumber", label: "Bank account number", pattern: /^[0-9]{6,34}$/, error: "Enter a bank account number with 6 to 34 digits." },
  { key: "pan", label: "PAN", pattern: /^[A-Z]{5}[0-9]{4}[A-Z]$/, error: "Enter a valid PAN." },
  { key: "uanNumber", label: "UAN", pattern: /^[0-9]{12}$/, error: "Enter a 12-digit UAN." },
  { key: "pfNumber", label: "PF number", pattern: /^[A-Z0-9 /-]{3,40}$/, error: "Enter a PF number using letters, digits, spaces, slashes or hyphens." },
] as const;

export type PayslipDetailKey = typeof PAYSLIP_DETAIL_FIELDS[number]["key"];
export type MaskedPayslipDetails = Record<PayslipDetailKey, string | null>;

export function maskPayrollId(value: unknown) {
  const identifier = String(value ?? "").trim();
  if (!identifier) return null;
  return identifier.length > 4 ? `••••${identifier.slice(-4)}` : "••••";
}

export function maskPayslipDetails(values: unknown): MaskedPayslipDetails {
  const details = values && typeof values === "object" ? values as Record<string, unknown> : {};
  return {
    bankName: details.bankName ? String(details.bankName).trim() : null,
    ifscCode: details.ifscCode ? String(details.ifscCode).trim().toUpperCase() : null,
    bankAccountNumber: maskPayrollId(details.bankAccountNumber),
    pan: maskPayrollId(details.pan),
    uanNumber: maskPayrollId(details.uanNumber),
    pfNumber: maskPayrollId(details.pfNumber),
  };
}
