"use client";
import React from "react";
import useSWR from "swr";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";
import {
  employerCostLabels,
  fiscalYear,
  type PayrollPolicy,
  type TaxProfile,
  type PackageBasis,
} from "@/lib/salary/ctcTypes";
import type { quoteCtc } from "@/lib/salary/ctcCalculator";
import PayrollEmployeePicker from "./PayrollEmployeePicker";
type Field = {
  key: string;
  label: string;
  type?: "number" | "date" | "bool" | "select";
  value?: string | number | boolean;
  options?: string[];
};
type Data = {
  employeeId: number;
  employees: { id: number; full_name: string }[];
  templates: {
    id: number;
    name: string;
    version: number;
    input_basis: PackageBasis;
    amount: number;
  }[];
  policies: {
    id: number;
    name: string;
    state_code: string;
    wage_category: string;
    effective_from: string;
    effective_to: string;
    rules: PayrollPolicy;
  }[];
  taxRules: {
    id: number;
    financial_year: string;
    regime: string;
    approved_at: string | null;
  }[];
  profiles: {
    id: number;
    financial_year: string;
    details: TaxProfile;
    proof_reference: string;
  }[];
  history: {
    id: number;
    effective_from: string;
    ctc_annual: number;
    payroll_package: Record<string, any> | null;
    pan: string | null;
    uan_number: string | null;
    pf_number: string | null;
    bank_account_number: string | null;
  }[];
  canApproveCompany: boolean;
};
const money = (v: number) =>
  Number(v).toLocaleString("en-IN", { style: "currency", currency: "INR" });
export function CtcForm({
  title,
  fields,
  save,
  children,
}: {
  title: string;
  fields: Field[];
  save: (values: Record<string, any>) => Promise<void>;
  children?: React.ReactNode;
}) {
  const [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState("");
  return (
    <section className={UI.card + " p-4"} aria-label={title}>
      <h3 className="mb-3 font-semibold">{title}</h3>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          setBusy(true);
          setError("");
          try {
            const data = new FormData(form),
              values: Record<string, any> = {};
            for (const f of fields) {
              const v = String(data.get(f.key) || "");
              values[f.key] =
                f.type === "number"
                  ? Number(v)
                  : f.type === "bool"
                    ? v === "true"
                    : v;
            }
            values.confirmed = data.has("confirmed");
            await save(values);
          } catch (e) {
            setError(e instanceof Error ? e.message : "Unable to save.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map((f) => (
              <label key={f.key} className={UI.label}>
                {f.label}
                {f.type === "bool" || f.type === "select" ? (
                  <select
                    className={UI.select}
                    name={f.key}
                    defaultValue={f.value === undefined ? "" : String(f.value)}
                    required
                  >
                    <option value="">Needs review — choose</option>
                    {(f.type === "bool"
                      ? ["true", "false"]
                      : f.options || []
                    ).map((v) => (
                      <option value={v} key={v}>
                        {v === "true" ? "Yes" : v === "false" ? "No" : v}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className={UI.input}
                    name={f.key}
                    type={
                      f.type === "number"
                        ? "number"
                        : f.type === "date"
                          ? "date"
                          : "text"
                    }
                    step="any"
                    required
                    defaultValue={f.value === undefined ? "" : String(f.value)}
                  />
                )}
              </label>
            ))}
          </div>
          {children}
          <label className="my-4 flex gap-2 text-sm">
            <input type="checkbox" name="confirmed" required />I have verified
            these details and approve this version.
          </label>
          <button className={UI.primaryButton} disabled={busy}>
            {busy ? "Saving…" : "Save approved version"}
          </button>
          {error && (
            <p role="alert" className="mt-3 text-red-700">
              {error}
            </p>
          )}
        </fieldset>
      </form>
    </section>
  );
}
export default function CtcSetup({
  employeeId: fixedEmployee,
  initialMonth,
  onDone,
  onCancel,
}: {
  employeeId?: number;
  initialMonth?: string;
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const [employee, setEmployee] = React.useState(String(fixedEmployee || "")),
    [month, setMonth] = React.useState(
      initialMonth || new Date().toISOString().slice(0, 7),
    ),
    [policyId, setPolicy] = React.useState(""),
    [basis, setBasis] = React.useState<PackageBasis>("monthly_net"),
    [amount, setAmount] = React.useState(""),
    [templateId, setTemplate] = React.useState("");
  const [preview, setPreview] = React.useState<{
      quote: ReturnType<typeof quoteCtc>;
      previewHash: string;
    } | null>(null),
    [message, setMessage] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [confirmation, setConfirmation] = React.useState(false);
  const [identifiers, setIdentifiers] = React.useState<Record<
    string,
    string
  > | null>(null);
  const companySetup = React.useRef<HTMLDetailsElement>(null);
  const employeeSetup = React.useRef<HTMLDetailsElement>(null);
  function openSetup(ref: React.RefObject<HTMLDetailsElement>) {
    if (ref.current) {
      ref.current.open = true;
      ref.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
  const { data, error, mutate, isLoading } = useSWR<Data>(
    "/api/hrms/ctc?employeeId=" + Number(employee || 0),
    dashboardFetcher,
    { revalidateOnFocus: false, keepPreviousData: true },
  );
  React.useEffect(() => {
    setPreview(null);
    setConfirmation(false);
  }, [employee, month, policyId, basis, amount, templateId, identifiers]);
  React.useEffect(() => setIdentifiers(null), [employee]);
  React.useEffect(() => {
    if (policyId || !data || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    const first = month + "-01";
    const last = new Date(
      Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0),
    )
      .toISOString()
      .slice(0, 10);
    const applicable = data.policies.filter(
      (p) => p.effective_from <= first && p.effective_to >= last,
    );
    if (applicable.length === 1) setPolicy(String(applicable[0].id));
  }, [data, month, policyId]);
  const send = async (body: Record<string, unknown>) => {
    await apiFetchJson("/api/hrms/ctc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setMessage("Approved version saved.");
    setPreview(null);
    await mutate();
  };
  if (error && !data)
    return (
      <p role="alert">
        Unable to load CTC setup. Check salary access and database migrations.
      </p>
    );
  if (!data) return <p>Loading saved CTC packages…</p>;
  const employeeLoading =
    isLoading || data.employeeId !== Number(employee || 0);
  const history = employeeLoading || error ? [] : data.history;
  const profile =
    employeeLoading || error
      ? undefined
      : data.profiles.find((p) => p.financial_year === fiscalYear(month));
  const identifierValues = {
    pan: history[0]?.pan || "",
    uanNumber: history[0]?.uan_number || "",
    pfNumber: history[0]?.pf_number || "",
    bankAccountNumber: history[0]?.bank_account_number || "",
    ...identifiers,
  };
  const request = {
    employeeId: Number(employee),
    policyId: Number(policyId),
    month,
    basis,
    amount: Number(amount),
    templateId: templateId ? Number(templateId) : null,
    ...(identifiers ? { identifiers } : {}),
  };
  return (
    <div className="space-y-5">
      <section className={UI.card + " p-4"} aria-label="CTC setup">
        <h2 className="text-lg font-semibold">
          Saved CTC packages up to ₹30 lakh
        </h2>
        <p className="my-2 text-sm">
          Select employee → enter the agreed monthly amount → review and save →
          generate payslip.
        </p>
        <p className="mb-3 text-sm">
          Enter any amount you agree with the employee. Templates are optional;
          there is no fixed monthly salary.
        </p>
        {employeeLoading && (
          <p role="status" className="my-2 text-sm">
            Loading selected employee’s salary details…
          </p>
        )}
        {error && (
          <p role="alert" className="my-2 text-sm">
            Could not load this employee’s details. Choose another employee or{" "}
            <button
              type="button"
              className="underline"
              onClick={() => void mutate()}
            >
              retry
            </button>
            .
          </p>
        )}
        {message && (
          <p role="status" className="my-3">
            {message}
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <PayrollEmployeePicker
            employees={data.employees}
            value={employee}
            onChange={setEmployee}
            fixed={Boolean(fixedEmployee)}
          />
          <label className={UI.label}>
            Effective month
            <input
              type="month"
              className={UI.input}
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
          </label>
          <div className={UI.label}>
            Verified company policy
            {!data.policies.length ? (
              <div className="rounded border border-[var(--ats-border)] p-3 text-sm">
                <p>No company payroll rules saved.</p>
                {data.canApproveCompany ? (
                  <button
                    type="button"
                    className="mt-2 underline"
                    onClick={() => openSetup(companySetup)}
                  >
                    Set up company payroll rules
                  </button>
                ) : (
                  <p>
                    Ask the workspace owner or admin to complete company payroll
                    setup.
                  </p>
                )}
              </div>
            ) : (
              <select
                aria-label="Verified company policy"
                className={UI.select}
                value={policyId}
                onChange={(e) => setPolicy(e.target.value)}
              >
                <option value="">Select reviewed policy</option>
                {data.policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.state_code} · {p.effective_from} to{" "}
                    {p.effective_to}
                  </option>
                ))}
              </select>
            )}
          </div>
          <label className={UI.label}>
            Reusable template
            <select
              className={UI.select}
              value={templateId}
              onChange={(e) => {
                setTemplate(e.target.value);
                const t = data.templates.find(
                  (t) => Number(t.id) === Number(e.target.value),
                );
                if (t) {
                  setBasis(t.input_basis);
                  setAmount(String(t.amount));
                }
              }}
            >
              <option value="">Custom amount</option>
              {data.templates.map((t) => (
                <option value={t.id} key={t.id}>
                  {t.name} · version {t.version}
                </option>
              ))}
            </select>
          </label>
          <label className={UI.label}>
            Amount represents
            <select
              className={UI.select}
              value={basis}
              onChange={(e) => {
                setBasis(e.target.value as PackageBasis);
                setTemplate("");
              }}
            >
              <option value="annual_ctc">
                Annual CTC — all agreed employee costs
              </option>
              <option value="monthly_gross">
                Monthly gross — before deductions
              </option>
              <option value="monthly_net">
                Monthly take-home — amount employee receives
              </option>
              <option value="monthly_ctc">
                Monthly package (CTC) — including employer costs
              </option>
            </select>
          </label>
          <label className={UI.label}>
            Amount (₹)
            <input
              className={UI.input}
              type="number"
              min="0.01"
              step="0.01"
              value={amount}
              placeholder="Enter your agreed amount"
              onChange={(e) => {
                setAmount(e.target.value);
                setTemplate("");
              }}
            />
          </label>
        </div>
        <p className="mt-3 text-sm">
          {basis === "monthly_net"
            ? `Agreed take-home: ${money(Number(amount || 0))} for a full paid month. We calculate the gross salary and company cost required after approved deductions.`
            : basis === "monthly_ctc"
              ? `Monthly company package: ${money(Number(amount || 0))}; annual CTC: ${money(Number(amount || 0) * 12)}. Take-home is calculated after employer costs and employee deductions.`
              : basis === "monthly_gross"
                ? "Monthly gross is before employee deductions. Choose Monthly take-home if the agreed amount must reach the employee after deductions."
                : "Annual CTC includes the agreed employer costs; take-home is calculated separately."}
        </p>
        {(!policyId ||
          !profile ||
          data.taxRules.filter(
            (r) => r.financial_year === fiscalYear(month) && r.approved_at,
          ).length !== 2) && (
          <section
            aria-label="Payroll setup steps"
            className="mt-3 rounded border border-[var(--ats-border)] p-3 text-sm"
          >
            <h3 className="font-semibold">
              Complete automatic payroll setup once
            </h3>
            <ol className="mt-2 list-decimal space-y-2 pl-5">
              <li>
                Company rules:{" "}
                {policyId ? "Selected" : "Not saved for this month"}.{" "}
                {data.canApproveCompany && (
                  <button
                    type="button"
                    className="underline"
                    onClick={() => openSetup(companySetup)}
                  >
                    Open company setup
                  </button>
                )}
              </li>
              <li>
                Tax rules for {fiscalYear(month)}:{" "}
                {data.taxRules.filter(
                  (r) =>
                    r.financial_year === fiscalYear(month) && r.approved_at,
                ).length === 2
                  ? "Approved"
                  : "Need approval"}
                .{" "}
                {data.canApproveCompany && (
                  <button
                    type="button"
                    className="underline"
                    onClick={() => openSetup(companySetup)}
                  >
                    Review tax rules
                  </button>
                )}
              </li>
              <li>
                Employee coverage and tax details:{" "}
                {profile
                  ? "Saved"
                  : employee
                    ? "Not saved"
                    : "Select an employee first"}
                .{" "}
                {employee && !employeeLoading && (
                  <button
                    type="button"
                    className="underline"
                    onClick={() => openSetup(employeeSetup)}
                  >
                    Open employee setup
                  </button>
                )}
              </li>
            </ol>
          </section>
        )}
        <details className="mt-3">
          <summary className="cursor-pointer text-sm">
            Optional payroll identifiers
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {Object.entries({
              pan: "PAN",
              uanNumber: "UAN",
              pfNumber: "PF number",
              bankAccountNumber: "Bank account number",
            }).map(([key, label]) => (
              <label className={UI.label} key={key}>
                {label}
                <input
                  className={UI.input}
                  value={identifierValues[key as keyof typeof identifierValues]}
                  onChange={(e) =>
                    setIdentifiers({
                      ...identifierValues,
                      [key]:
                        key === "pan"
                          ? e.target.value.toUpperCase()
                          : e.target.value,
                    })
                  }
                />
              </label>
            ))}
          </div>
          <p className="mt-2 text-sm">
            Blank optional fields can be cleared. Existing issued documents
            remain unchanged.
          </p>
        </details>
        <p className="mt-3 text-sm">
          Employee tax-year setup:{" "}
          {profile
            ? "Approved version " + profile.id + " · " + profile.details.regime
            : "Needs review for " + fiscalYear(month)}
          . Company tax rules:{" "}
          {data.taxRules.filter(
            (r) => r.financial_year === fiscalYear(month) && r.approved_at,
          ).length === 2
            ? "Approved"
            : "Needs review"}
          .
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            className={UI.secondaryButton}
            disabled={busy || employeeLoading || Boolean(error)}
            onClick={async () => {
              if (!employee) {
                setMessage("Select an employee first.");
                return;
              }
              if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
                setMessage("Enter your monthly or annual amount.");
                return;
              }
              if (!policyId) {
                setMessage(
                  "No company payroll rules are saved for this month. Complete company setup to calculate automatic deductions.",
                );
                openSetup(companySetup);
                return;
              }
              if (
                data.taxRules.filter(
                  (r) =>
                    r.financial_year === fiscalYear(month) && r.approved_at,
                ).length !== 2
              ) {
                setMessage(
                  "Approve the company tax rules for this financial year first.",
                );
                openSetup(companySetup);
                return;
              }
              if (!profile) {
                setMessage(
                  "Save this employee’s coverage and tax details first.",
                );
                openSetup(employeeSetup);
                return;
              }
              setBusy(true);
              setMessage("");
              try {
                setPreview(
                  await apiFetchJson("/api/hrms/ctc", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "estimate", ...request }),
                  }),
                );
              } catch (e) {
                setMessage(
                  e instanceof Error ? e.message : "Unable to estimate.",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            Preview breakup and both regimes
          </button>
          {onCancel && (
            <button className={UI.secondaryButton} onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </section>
      {preview && (
        <section className={UI.card + " p-4"} aria-label="CTC preview">
          <h3 className="font-semibold">Reviewed company budget and salary</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {[
              ["Annual CTC", preview.quote.ctcAnnual],
              ["Monthly cash gross", preview.quote.grossMonthly],
              ["Monthly employer costs", preview.quote.cost.totalEmployer],
              ["Estimated take-home", preview.quote.selected.net],
              ["TDS for selected month", preview.quote.selected.monthlyTds],
              [
                "Annual budget rounding reserve",
                preview.quote.budgetRoundingReserve,
              ],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <p>{label}</p>
                <strong>{money(Number(value))}</strong>
              </div>
            ))}
          </div>
          <div className="my-3 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr>
                  <th>Monthly component</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries({
                  Basic: preview.quote.cost.basic,
                  HRA: preview.quote.cost.hra,
                  "Remaining allowance": preview.quote.cost.allowance,
                  ...Object.fromEntries(
                    Object.entries(preview.quote.cost.benefits).map(
                      ([key, value]) => [employerCostLabels[key] || key, value],
                    ),
                  ),
                  "Employee PF": preview.quote.cost.employeePf,
                  "Employee ESI": preview.quote.cost.employeeEsi,
                  "Professional tax": preview.quote.cost.professionalTax,
                }).map(([k, v]) => (
                  <tr key={k}>
                    <td className="p-2">{k}</td>
                    <td>{money(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(preview.quote.comparison).map(([regime, t]) => (
              <div className="rounded border p-3" key={regime}>
                <h4 className="font-semibold">
                  {regime === "new_regime" ? "New regime" : "Old regime"}
                </h4>
                <p>Projected annual tax: {money(t.annualTax)}</p>
                <p>This month TDS: {money(t.monthlyTds)}</p>
                <p>Estimated take-home: {money(t.net)}</p>
              </div>
            ))}
          </div>
          {preview.quote.assumptions.map((n) => (
            <p className="mt-2 text-sm" key={n}>
              {n}
            </p>
          ))}
          {preview.quote.takeHomeDifference != null && (
            <p className="mt-2 text-sm">
              Difference from requested take-home:{" "}
              {money(preview.quote.takeHomeDifference)}. Review threshold and
              rounding effects before agreeing.
            </p>
          )}
          <label className="my-4 flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirmation}
              onChange={(e) => setConfirmation(e.target.checked)}
            />
            I approve this CTC, employer costs, coverage, selected regime and
            effective month.
          </label>
          <button
            className={UI.primaryButton}
            disabled={!confirmation || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await send({
                  action: "save",
                  ...request,
                  confirmed: true,
                  previewHash: preview.previewHash,
                });
                onDone?.();
              } catch (e) {
                setMessage(e instanceof Error ? e.message : "Unable to save.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Save employee CTC
          </button>
        </section>
      )}
      {employee && !employeeLoading && !error && (
        <details ref={employeeSetup} className={UI.card + " scroll-mt-24 p-4"}>
          <summary className="cursor-pointer font-semibold">
            Employee coverage and tax declarations — HR entry
          </summary>
          <p className="my-3 text-sm">
            Confirm state/category against the selected policy. Record the
            employee’s regime choice and approve deduction proofs. Zero must
            mean verified zero.
          </p>
          <CtcForm
            key={
              employee + "-" + fiscalYear(month) + "-" + (profile?.id || "new")
            }
            title={"Tax-year setup " + fiscalYear(month)}
            fields={taxFields(profile?.details, fiscalYear(month))}
            save={async (values) => {
              const { proofReference, confirmed, ...details } = values;
              if (details.esiContinueUntil === "none")
                details.esiContinueUntil = null;
              await send({
                action: "profile",
                employeeId: Number(employee),
                financialYear: fiscalYear(month),
                details,
                proofReference,
                confirmed,
              });
            }}
          />
        </details>
      )}
      {employee && !employeeLoading && !error && (
        <section className={UI.card + " p-4"} aria-label="Saved salary history">
          <h3 className="font-semibold">Saved package history</h3>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr>
                  <th>Effective</th>
                  <th>Annual CTC</th>
                  <th>Calculation</th>
                  <th>CTC statement</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="p-2">{h.effective_from}</td>
                    <td>{money(Number(h.ctc_annual))}</td>
                    <td>
                      {h.payroll_package
                        ? "Reviewed CTC"
                        : "Existing agreed / legacy setup"}
                    </td>
                    <td>
                      {h.payroll_package && (
                        <a
                          className="underline"
                          href={`/api/hrms/ctc/${employee}/breakup?structureId=${h.id}`}
                        >
                          Download PDF
                        </a>
                      )}
                      {h.payroll_package && (
                        <a
                          className="ml-3 underline"
                          href={`/hrms/employees/${employee}?tab=salary&salaryMonth=${h.effective_from.slice(0, 7)}`}
                        >
                          Generate payslip
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {data.canApproveCompany && (
        <details ref={companySetup} className={UI.card + " scroll-mt-24 p-4"}>
          <summary className="cursor-pointer font-semibold">
            Company payroll rules, tax approval and templates
          </summary>
          <p className="my-3 text-sm">
            Approve only after verifying registrations, statutory rules, minimum
            wages and source documents. Each save creates a separate version.
          </p>
          <CompanyPolicyForm send={send} />
          <div className="mt-4 space-y-3">
            {data.taxRules.map((r) => (
              <div key={r.id} className="rounded border p-3">
                <p>
                  {r.financial_year} · {r.regime} ·{" "}
                  {r.approved_at ? "Approved" : "Needs review"}
                </p>
                {!r.approved_at && (
                  <CtcForm
                    title={`Approve ${r.financial_year} ${r.regime}`}
                    fields={[
                      {
                        key: "note",
                        label:
                          "Official rules and benchmark verification reference",
                      },
                    ]}
                    save={async (values) =>
                      send({ action: "approveTax", id: r.id, ...values })
                    }
                  />
                )}
              </div>
            ))}
          </div>
          <div className="mt-4">
            <CtcForm
              title="Save reusable template version"
              fields={[
                { key: "name", label: "Template name" },
                {
                  key: "basis",
                  label: "Input basis",
                  type: "select",
                  options: [
                    "annual_ctc",
                    "monthly_ctc",
                    "monthly_gross",
                    "monthly_net",
                  ],
                },
                { key: "amount", label: "Amount (₹)", type: "number" },
              ]}
              save={async (values) => send({ action: "template", ...values })}
            />
          </div>
        </details>
      )}
    </div>
  );
}
function taxFields(profile: TaxProfile | undefined, fy: string): Field[] {
  const fields: Field[] = [
    {
      key: "regime",
      label: "Recorded employee tax regime",
      type: "select",
      options: ["new_regime", "old_regime"],
      value: profile?.regime,
    },
    ...(
      [
        [
          "priorCompanyPayrollReviewed",
          "Earlier company payroll and opening figures reconciled",
        ],
        ["resident", "Resident in India"],
        [
          "medicalSelfSenior",
          "80D self/family insured senior-citizen eligibility verified",
        ],
        [
          "medicalParentsSenior",
          "80D parent insured senior-citizen eligibility verified",
        ],
        ["pfCovered", "PF coverage applies (including continuing membership)"],
        ["esiCovered", "ESI coverage applies"],
        ["gratuityCovered", "Gratuity provision applies"],
        ["bonusCovered", "Statutory bonus provision applies"],
        ["minimumWageConfirmed", "State/category and minimum wage verified"],
        ["hraMetro", "HRA eligible metro under tax rules"],
        [
          "specialRateIncome",
          "Special-rate income present (requires CA review)",
        ],
      ] as const
    ).map(([key, label]) => ({
      key,
      label,
      type: "bool" as const,
      value: profile?.[key],
    })),
    {
      key: "ageAtYearEnd",
      label: "Age at tax-year end",
      type: "number",
      value: profile?.ageAtYearEnd,
    },
    {
      key: "openingThroughMonth",
      label: "Company opening payroll through (YYYY-MM)",
      value: profile?.openingThroughMonth ?? fy.slice(3, 7) + "-03",
    },
    {
      key: "esiContinueUntil",
      label: "ESI continuation end (YYYY-MM-DD or none)",
      value: profile?.esiContinueUntil ?? "none",
    },
  ];
  for (const [key, label] of Object.entries({
    remainingTaxableBonus:
      "Remaining taxable bonus expected this tax year (not already paid)",
    openingGross: "Company payroll opening gross (annual year-to-date)",
    openingTds: "Company payroll opening TDS withheld",
    openingEmployeePf: "Company payroll opening employee PF",
    openingProfessionalTax: "Company payroll opening PT",
    openingHraExemption: "Company payroll opening approved HRA exemption",
    old80C: "Approved 80C investments excluding payroll PF (annual)",
    old80DSelf: "Approved medical insurance: self/family (annual)",
    old80DParents: "Approved medical insurance: parents (annual)",
    oldNpsSelf: "Approved additional self NPS deduction (annual)",
    oldOtherDeductions: "Other verified old-regime deductions (annual)",
    rentMonthly: "Verified monthly rent",
    previousSalary: "Previous-employer gross salary this year",
    previousEmployeePf: "Previous-employer employee PF eligible under 80C",
    previousExemptions: "Approved previous-employer old-regime exemptions",
    previousTds: "Previous-employer TDS already withheld",
    otherOrdinaryIncome: "Other declared ordinary income (annual)",
    housePropertyLoss: "Approved old-regime house-property loss (annual)",
    additionalEmployeeDeduction:
      "Other authorised employee deduction (monthly)",
  }))
    fields.push({
      key,
      label: label + " (₹)",
      type: "number",
      value: (profile?.[key as keyof TaxProfile] as number) ?? 0,
    });
  fields.push({
    key: "proofReference",
    label: "Employee choice, coverage and proof verification reference",
  });
  return fields;
}
function CompanyPolicyForm({
  send,
}: {
  send: (body: Record<string, unknown>) => Promise<void>;
}) {
  const defaults: Record<string, number | boolean | string> = {
    basicPercent: 50,
    hraPercentOfBasic: 40,
    wageFloorPercent: 50,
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
  };
  const labels: Record<string, string> = {
    minimumMonthlyWage: "Verified minimum monthly wage (₹)",
    minimumWageBasis: "Minimum-wage comparison basis",
    basicPercent: "Basic % of cash gross",
    hraPercentOfBasic: "HRA % of Basic",
    wageFloorPercent: "Statutory wage floor %",
    includeEmployerPfInWages: "Employer PF included in wage-floor remuneration",
    includeBonusInWages: "Statutory bonus included in wage-floor remuneration",
    pfCeiling: "Applicable PF wage ceiling (₹)",
    employeePfPercent: "Employee PF %",
    employerPfPercent: "Employer PF % (includes EPS allocation)",
    pfCapProration: "PF cap proration rule",
    pfRound: "PF rounding rule",
    esiCeiling: "ESI eligibility wage ceiling (₹)",
    employeeEsiPercent: "Employee ESI %",
    employerEsiPercent: "Employer ESI %",
    esiWageBasis: "ESI wage basis",
    esiRound: "ESI rounding rule",
    gratuityMonthlyPercent: "Monthly gratuity provision % of statutory wages",
    bonusMonthly: "Verified monthly statutory bonus provision (₹)",
    insuranceMonthly: "Approved monthly insurance cost (₹)",
    otherEmployerMonthly: "Other agreed employer benefits per month (₹)",
    transitionApproved:
      "Month-specific statutory transition instructions verified",
  };
  const booleans = [
    "includeEmployerPfInWages",
    "includeBonusInWages",
    "transitionApproved",
  ];
  const choices: Record<string, string[]> = {
    minimumWageBasis: ["cash_gross", "statutory", "basic_da"],
    pfCapProration: ["paid_calendar_days", "full_month"],
    pfRound: ["rupee", "paise"],
    esiWageBasis: ["statutory", "cash_gross"],
    esiRound: ["ceil_rupee", "paise"],
  };
  const fields: Field[] = [
    { key: "name", label: "Policy name" },
    { key: "state", label: "Payroll work-state code" },
    { key: "category", label: "Verified industry / zone / wage category" },
    { key: "from", label: "Effective from", type: "date" },
    { key: "to", label: "Effective to", type: "date" },
    ...Object.entries(labels).map(([key, label]) => ({
      key,
      label,
      type: booleans.includes(key)
        ? ("bool" as const)
        : choices[key]
          ? ("select" as const)
          : ("number" as const),
      options: choices[key],
      value: defaults[key],
    })),
  ];
  for (let i = 0; i < 3; i++)
    fields.push(
      {
        key: `threshold${i}`,
        label: `PT band ${i + 1}: above salary (₹)`,
        type: "number",
        value: [0, 15000, 20000][i],
      },
      {
        key: `pt${i}`,
        label: `PT band ${i + 1}: normal month (₹)`,
        type: "number",
        value: 0,
      },
      {
        key: `feb${i}`,
        label: `PT band ${i + 1}: February (₹)`,
        type: "number",
        value: 0,
      },
    );
  fields.push({
    key: "sources",
    label: "Official rule / minimum wage sources and CA verification reference",
  });
  return (
    <CtcForm
      title="Approve company policy version"
      fields={fields}
      save={async (v) => {
        const {
          name,
          state,
          category,
          from,
          to,
          sources,
          confirmed,
          ...rules
        } = v;
        const ptBands = [];
        for (let i = 0; i < 3; i++) {
          ptBands.push({
            above: rules[`threshold${i}`],
            monthly: rules[`pt${i}`],
            february: rules[`feb${i}`],
          });
          delete rules[`threshold${i}`];
          delete rules[`pt${i}`];
          delete rules[`feb${i}`];
        }
        await send({
          action: "policy",
          name,
          state,
          category,
          from,
          to,
          sources,
          confirmed,
          rules: { ...rules, ptBands },
        });
      }}
    />
  );
}
