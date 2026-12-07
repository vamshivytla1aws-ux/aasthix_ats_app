"use client";
import React from "react";
import { UI } from "@/lib/ui";
import { apiFetchJson } from "@/lib/apiClient";
import {
  minimumWageIssues,
  type CompanyFacts,
  type MinimumWageField,
} from "@/lib/salary/simpleRules";
export async function simplePost<T = any>(body: unknown) {
  return apiFetchJson<T>("/api/hrms/payroll/simple", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
export function CompanyFactsForm({
  month,
  existing,
  saved,
}: {
  month: string;
  existing?: CompanyFacts;
  saved: () => Promise<void>;
}) {
  const [message, setMessage] = React.useState(""),
    [busy, setBusy] = React.useState(false);
  const [f, setF] = React.useState<CompanyFacts>(
    existing || {
      state: "TG",
      city: "",
      headcount: 6,
      highestHeadcount: null,
      pfRegistered: true,
      esiRegistered: false,
      ordinaryOffice: null,
      minimumWage: null,
      wageCategory: "",
      minimumFrom: null,
      minimumThrough: null,
      minimumReference: "",
    },
  );
  function set(key: keyof CompanyFacts, value: any) {
    setF((old) => ({ ...old, [key]: value }));
  }
  const wageIssues = minimumWageIssues(f, month);
  const wageDetails = React.useRef<HTMLDetailsElement>(null);
  React.useEffect(() => {
    if (wageIssues.length && wageDetails.current)
      wageDetails.current.open = true;
  }, [wageIssues.length]);
  const fieldPrefix = React.useId();
  function fieldProps(field: MinimumWageField) {
    return {
      "aria-invalid": wageIssues.some((issue) => issue.field === field),
      "aria-describedby": `${fieldPrefix}-${field}`,
    };
  }
  function fieldNote(field: MinimumWageField, help: string) {
    const issue = wageIssues.find((issue) => issue.field === field);
    return (
      <p
        id={`${fieldPrefix}-${field}`}
        className={"mt-1 text-sm " + (issue ? "text-amber-800" : "")}
      >
        {issue?.message ?? help}
      </p>
    );
  }
  return (
    <form
      className="mt-3"
      aria-label="Company payroll facts"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMessage("");
        try {
          await simplePost({ action: "company", facts: f, confirmed: true });
          await saved();
          setMessage("Company facts saved.");
        } catch (e) {
          setMessage(e instanceof Error ? e.message : "Unable to save.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy}>
        <div className="grid gap-3 sm:grid-cols-2">
          <p>State: Telangana</p>
          <label className={UI.label}>
            Work city / district
            <input
              className={UI.input}
              value={f.city}
              onChange={(e) => set("city", e.target.value)}
            />
          </label>
          <label className={UI.label}>
            Current staff including contract staff
            <input
              className={UI.input}
              type="number"
              min="1"
              value={f.headcount}
              onChange={(e) => set("headcount", Number(e.target.value))}
            />
          </label>
          <label className={UI.label}>
            Highest staff count ever
            <input
              className={UI.input}
              type="number"
              min={f.headcount}
              value={f.highestHeadcount ?? ""}
              placeholder="Leave blank if unknown"
              onChange={(e) =>
                set(
                  "highestHeadcount",
                  e.target.value === "" ? null : Number(e.target.value),
                )
              }
            />
          </label>
          {(["pfRegistered", "esiRegistered"] as const).map((key) => (
            <label className={UI.label} key={key}>
              {key === "pfRegistered"
                ? "Company PF registered"
                : "Company ESI registered"}
              <select
                className={UI.select}
                value={String(f[key])}
                onChange={(e) => set(key, e.target.value === "true")}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
          ))}
          <label className={UI.label}>
            Ordinary office work, without hazardous operations
            <select
              className={UI.select}
              value={f.ordinaryOffice === null ? "" : String(f.ordinaryOffice)}
              onChange={(e) =>
                set(
                  "ordinaryOffice",
                  e.target.value === "" ? null : e.target.value === "true",
                )
              }
            >
              <option value="">Not confirmed</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>
          </label>
        </div>
        <details className="my-3" ref={wageDetails}>
          <summary className="cursor-pointer font-medium">
            Minimum-wage check for your staff
          </summary>
          <p className="my-2 text-sm">
            Checking salary month: <strong>{month}</strong>. City, job category
            and effective dates determine the wage floor. Leave unknown details
            blank to save a draft; payroll approval requires a confirmed
            applicable rate. These are facts about your staff, not tax formulas
            or a CA certificate.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={UI.label}>
                Staff wage category
                <input
                  className={UI.input}
                  placeholder="Job classification from the wage schedule"
                  {...fieldProps("wageCategory")}
                  value={f.wageCategory}
                  onChange={(e) => set("wageCategory", e.target.value)}
                />
              </label>
              {fieldNote(
                "wageCategory",
                "Enter a job classification, such as Computer Operator, only if it matches the employee’s duties. Do not enter a salary amount here.",
              )}
            </div>
            <div>
              <label className={UI.label}>
                Applicable minimum monthly wage (₹)
                <input
                  className={UI.input}
                  type="number"
                  min="0.01"
                  step="0.01"
                  {...fieldProps("minimumWage")}
                  value={f.minimumWage ?? ""}
                  onChange={(e) =>
                    set(
                      "minimumWage",
                      e.target.value === "" ? null : Number(e.target.value),
                    )
                  }
                />
              </label>
              {fieldNote(
                "minimumWage",
                "Use the verified wage floor for this category, location and period. The employee’s agreed salary is entered in the salary form.",
              )}
            </div>
            <div>
              <label className={UI.label}>
                Wage floor applicable from
                <input
                  className={UI.input}
                  type="month"
                  {...fieldProps("minimumFrom")}
                  value={f.minimumFrom ?? ""}
                  onChange={(e) => set("minimumFrom", e.target.value || null)}
                />
              </label>
              {fieldNote(
                "minimumFrom",
                "First month covered by the source. A June rate cannot be used for a May payslip.",
              )}
            </div>
            <div>
              <label className={UI.label}>
                Wage floor valid through
                <input
                  className={UI.input}
                  type="month"
                  {...fieldProps("minimumThrough")}
                  value={f.minimumThrough ?? ""}
                  onChange={(e) =>
                    set("minimumThrough", e.target.value || null)
                  }
                />
              </label>
              {fieldNote(
                "minimumThrough",
                "Last month covered by the source. Do not assume that a rate is valid until financial-year end.",
              )}
            </div>
            <div>
              <label className={UI.label}>
                Notification / verification reference
                <input
                  className={UI.input}
                  placeholder="Source link or notification number and date"
                  {...fieldProps("minimumReference")}
                  value={f.minimumReference}
                  onChange={(e) => set("minimumReference", e.target.value)}
                />
              </label>
              {fieldNote(
                "minimumReference",
                "Keep the notification or verification source so the rate and dates can be checked later.",
              )}
              <a
                className="text-sm underline"
                href="https://labour.telangana.gov.in/MinRatesWages.do"
                target="_blank"
                rel="noreferrer"
              >
                Telangana Labour Department wage schedules
              </a>
            </div>
          </div>
          {wageIssues.length > 0 && (
            <p className="my-3 text-sm" aria-live="polite">
              {wageIssues.length} minimum-wage field
              {wageIssues.length === 1 ? " needs" : "s need"} attention for{" "}
              {month}. You can save these as draft company facts; salary
              approval stays pending.
            </p>
          )}
        </details>
        <label className="my-3 flex gap-2">
          <input type="checkbox" required />I confirm the entered company facts;
          blank items are still unknown.
        </label>
        <button className={UI.primaryButton}>
          {busy ? "Saving…" : "Save company facts"}
        </button>
        {message && (
          <p role="status" className="mt-3">
            {message}
          </p>
        )}
      </fieldset>
    </form>
  );
}
const optionalAmounts: Record<string, string> = {
  previousSalary: "Reported previous-employer salary",
  previousTds: "Previous-employer TDS",
  previousEmployeePf: "Previous-employer employee PF",
  previousExemptions: "Previous salary exemptions (old regime)",
  otherOrdinaryIncome: "Reported other ordinary income",
  old80C: "Other approved 80C deductions (PF is added automatically)",
  old80DSelf: "Approved medical deduction — self/family",
  old80DParents: "Approved medical deduction — parents",
  oldNpsSelf: "Approved additional NPS deduction",
  oldOtherDeductions: "Other approved old-regime deductions",
  rentMonthly: "Eligible monthly rent (old regime)",
  housePropertyLoss: "Approved house-property loss (old regime)",
  openingGross: "Earlier company gross not in issued payslips",
  openingTds: "Earlier company TDS not in issued payslips",
  openingEmployeePf: "Earlier company PF not in issued payslips",
  openingProfessionalTax: "Earlier company PT not in issued payslips",
  openingHraExemption: "Earlier company HRA exemption",
  remainingTaxableBonus:
    "Remaining taxable bonus not already in projected salary",
};
export function EmployeeFactsForm({
  employeeId,
  month,
  existing,
  pfRegistered,
  proposedPfMember,
  companyChecksPending = false,
  saved,
}: {
  employeeId: number;
  month: string;
  existing: any;
  pfRegistered: boolean;
  proposedPfMember?: boolean;
  companyChecksPending?: boolean;
  saved: () => Promise<void>;
}) {
  const [message, setMessage] = React.useState(""),
    [busy, setBusy] = React.useState(false);
  const prior = existing?.simple_employee_facts;
  const [f, setF] = React.useState({
    resident: prior?.resident ?? existing?.details?.resident ?? true,
    ageBand:
      prior?.ageBand ??
      (existing?.details?.ageAtYearEnd >= 80
        ? "80plus"
        : existing?.details?.ageAtYearEnd >= 60
          ? "60to79"
          : "under60"),
    pfMember:
      proposedPfMember ??
      prior?.pfMember ??
      existing?.details?.pfCovered ??
      pfRegistered,
    regime: prior?.regime ?? existing?.details?.regime ?? "new_regime",
  });
  const [declarations, setDeclarations] = React.useState<Record<string, any>>(
    {},
  );
  return (
    <form
      className="mt-3"
      aria-label="Employee payroll facts"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMessage("");
        try {
          await simplePost({
            action: "employee",
            employeeId,
            month,
            confirmed: true,
            facts: { ...f, earlierPayrollComplete: true, declarations },
          });
          await saved();
          setMessage("Employee details saved.");
        } catch (e) {
          setMessage(e instanceof Error ? e.message : "Unable to save.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={UI.label}>
            Tax regime
            <select
              className={UI.select}
              value={f.regime}
              onChange={(e) => setF({ ...f, regime: e.target.value })}
            >
              <option value="new_regime">
                New regime — default unless another choice is recorded
              </option>
              <option value="old_regime">
                Old regime — employee choice recorded
              </option>
            </select>
          </label>
          <label className={UI.label}>
            Resident in India for tax purposes
            <select
              className={UI.select}
              value={String(f.resident)}
              onChange={(e) =>
                setF({ ...f, resident: e.target.value === "true" })
              }
            >
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>
          </label>
          <label className={UI.label}>
            Age at financial-year end
            <select
              className={UI.select}
              value={f.ageBand}
              onChange={(e) => setF({ ...f, ageBand: e.target.value })}
            >
              <option value="under60">Below 60</option>
              <option value="60to79">60–79</option>
              <option value="80plus">80 or above</option>
            </select>
          </label>
          <label className={UI.label}>
            PF membership applies
            <select
              className={UI.select}
              value={String(f.pfMember)}
              onChange={(e) =>
                setF({ ...f, pfMember: e.target.value === "true" })
              }
            >
              <option value="true">Yes</option>
              <option value="false">No — eligibility checked</option>
            </select>
          </label>
        </div>
        <details className="my-3">
          <summary className="cursor-pointer">
            Optional declarations and previous payroll
          </summary>
          <p className="my-2 text-sm">
            Only enter amounts reported and supported by the employee. Existing
            declarations are retained when unchanged. Previous salary and
            opening balances must not duplicate issued payslips.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(optionalAmounts).map(([key, label]) => (
              <label className={UI.label} key={key}>
                {label} (₹)
                <input
                  className={UI.input}
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder={String(
                    existing?.details?.[key] ?? "Not reported",
                  )}
                  value={declarations[key] ?? ""}
                  onChange={(e) =>
                    setDeclarations((old) => {
                      const next = { ...old };
                      if (e.target.value === "") delete next[key];
                      else next[key] = Number(e.target.value);
                      return next;
                    })
                  }
                />
              </label>
            ))}
            <label className={UI.label}>
              Opening company payroll ends in
              <input
                className={UI.input}
                type="month"
                value={declarations.openingThroughMonth ?? ""}
                onChange={(e) =>
                  setDeclarations((old) => {
                    const next = { ...old };
                    if (e.target.value)
                      next.openingThroughMonth = e.target.value;
                    else delete next.openingThroughMonth;
                    return next;
                  })
                }
              />
            </label>
            {[
              "medicalSelfSenior",
              "medicalParentsSenior",
              "hraMetro",
              "specialRateIncome",
            ].map((key) => (
              <label className="flex gap-2" key={key}>
                <input
                  type="checkbox"
                  checked={
                    declarations[key] ?? existing?.details?.[key] ?? false
                  }
                  onChange={(e) =>
                    setDeclarations({
                      ...declarations,
                      [key]: e.target.checked,
                    })
                  }
                />
                {
                  (
                    {
                      medicalSelfSenior:
                        "Self/family medical senior eligibility verified",
                      medicalParentsSenior:
                        "Parents medical senior eligibility verified",
                      hraMetro: "HRA eligible metro",
                      specialRateIncome:
                        "Special-rate income reported — requires review",
                    } as Record<string, string>
                  )[key]
                }
              </label>
            ))}
          </div>
        </details>
        <label className="my-3 flex gap-2">
          <input type="checkbox" required />I confirm these employee facts and
          that earlier company payroll is recorded here or entered as opening
          balances. Unreported external income and deductions are not included.
        </label>
        {companyChecksPending && (
          <p className="my-3 text-sm" aria-live="polite">
            First save company payroll settings that cover {month}. Then confirm
            this employee’s details here. These selections are proposals until
            you confirm them.
          </p>
        )}
        <button className={UI.primaryButton} disabled={companyChecksPending}>
          {busy ? "Saving…" : "Confirm employee details"}
        </button>
        {message && (
          <p role="status" className="mt-3">
            {message}
          </p>
        )}
      </fieldset>
    </form>
  );
}
