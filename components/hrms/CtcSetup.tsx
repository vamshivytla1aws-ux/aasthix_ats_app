"use client";
import React from "react";
import useSWR from "swr";
import { UI } from "@/lib/ui";
import { dashboardFetcher } from "@/lib/swrFetcher";
import {
  fiscalYear,
  employerCostLabels,
  type PackageBasis,
} from "@/lib/salary/ctcTypes";
import { companyBlockers, type CompanyFacts } from "@/lib/salary/simpleRules";
import type { previewSimpleSalary } from "@/lib/salary/simpleService";
import PayrollEmployeePicker from "./PayrollEmployeePicker";
import { salarySetupProposal } from "@/lib/salary/setupProposal";
import {
  CompanyFactsForm,
  EmployeeFactsForm,
  simplePost,
} from "./SimplePayrollForms";
type Preview = Awaited<ReturnType<typeof previewSimpleSalary>>;
type Data = {
  templates: {
    id: number;
    name: string;
    input_basis: PackageBasis;
    amount: number;
  }[];
  employeeId: number;
  employees: { id: number; full_name: string; joining_date?: string | null }[];
  company: { id: number; facts: CompanyFacts } | null;
  canApproveCompany: boolean;
  profiles: any[];
  history: {
    id: number;
    effective_from: string;
    ctc_annual: string;
    payroll_package: any;
    agreed_breakup?: unknown;
    package_review?: unknown;
    pan?: string;
    uan_number?: string;
    pf_number?: string;
    bank_account_number?: string;
  }[];
  drafts: {
    id: number;
    input: {
      month: string;
      basis: PackageBasis;
      amount: number;
      pfEnabled?: boolean;
    };
    created_at: string;
  }[];
  ruleVersion: string;
  ruleSources: string[];
};
const currency = (v: number) =>
  Number(v).toLocaleString("en-IN", { style: "currency", currency: "INR" });
const labels: Record<PackageBasis, string> = {
  monthly_gross: "Monthly salary before deductions",
  monthly_net: "Monthly take-home after deductions",
  annual_ctc: "Annual CTC including employer costs",
  monthly_ctc: "Monthly package including employer costs",
};
const endpoint = "/api/hrms/payroll/simple";
export default function CtcSetup({
  employeeId: fixedEmployee,
  initialMonth,
  onDone,
  onCancel,
  initialAmount,
  previewOnOpen = false,
  initialShowPfDetails = true,
  prefillSavedDraft = false,
}: {
  employeeId?: number;
  initialMonth?: string;
  onDone?: () => void;
  onCancel?: () => void;
  initialAmount?: number;
  previewOnOpen?: boolean;
  initialShowPfDetails?: boolean;
  prefillSavedDraft?: boolean;
}) {
  const [employee, setEmployee] = React.useState(String(fixedEmployee || ""));
  const [showPfDetails, setShowPfDetails] =
    React.useState(initialShowPfDetails);
  const [pfChoice, setPfChoice] = React.useState<boolean | undefined>();
  React.useEffect(() => setPfChoice(undefined), [employee]);
  const [month, setMonth] = React.useState(
    initialMonth || new Date().toISOString().slice(0, 7),
  );
  const [basis, setBasis] = React.useState<PackageBasis>(
      initialAmount ? "annual_ctc" : "monthly_gross",
    ),
    [amount, setAmount] = React.useState(
      initialAmount ? String(initialAmount) : "",
    );
  const [preview, setPreview] = React.useState<Preview | null>(null),
    [busy, setBusy] = React.useState(false),
    [message, setMessage] = React.useState("");
  const [identifiers, setIdentifiers] = React.useState<Record<
    string,
    string
  > | null>(null);
  React.useEffect(() => setIdentifiers(null), [employee]);
  const companyRef = React.useRef<HTMLDetailsElement>(null),
    employeeRef = React.useRef<HTMLDetailsElement>(null);
  const [freshData, setFreshData] = React.useState<Data | null>(null);
  const { data, error, isLoading, isValidating, mutate } = useSWR<Data>(
    endpoint + "?employeeId=" + Number(employee || 0),
    dashboardFetcher,
    {
      keepPreviousData: true,
      revalidateOnFocus: false,
      revalidateOnMount: true,
      dedupingInterval: 0,
      onSuccess: setFreshData,
    },
  );
  const employeeLoading =
    isLoading || Boolean(data && data.employeeId !== Number(employee || 0));
  const monthEdited = React.useRef(Boolean(initialMonth));
  React.useEffect(() => {
    if (
      initialMonth ||
      monthEdited.current ||
      employeeLoading ||
      isValidating ||
      !freshData ||
      freshData.employeeId !== Number(employee || 0) ||
      freshData.history.length
    )
      return;
    const joined = freshData.employees
      .find((e) => e.id === Number(employee))
      ?.joining_date?.slice(0, 7);
    if (
      joined &&
      fiscalYear(joined) === fiscalYear(new Date().toISOString().slice(0, 7))
    )
      setMonth(joined);
  }, [initialMonth, employeeLoading, isValidating, freshData, employee]);
  const loadedDraft = React.useRef(false);
  const [draftOrigin, setDraftOrigin] = React.useState("");
  React.useEffect(() => {
    if (
      !prefillSavedDraft ||
      loadedDraft.current ||
      employeeLoading ||
      isValidating ||
      !freshData ||
      freshData.employeeId !== Number(employee || 0) ||
      initialAmount ||
      amount
    )
      return;
    loadedDraft.current = true;
    const saved = salarySetupProposal(
      freshData.history,
      freshData.drafts,
      month,
      freshData.profiles.find((p) => p.financial_year === fiscalYear(month))
        ?.details?.pfCovered,
    );
    if (!saved) return;
    setBasis(saved.input.basis);
    setAmount(String(saved.input.amount));
    setPfChoice(saved.input.pfEnabled);
    setIdentifiers(saved.input.identifiers ?? null);
    setDraftOrigin(
      saved.source === "approved"
        ? `Using the approved package saved from ${saved.sourceMonth}. Review and save it from ${month}; later months reuse the salary until the next saved change.`
        : `Loaded draft #${saved.id} from ${saved.sourceMonth}. Review it for ${month}.`,
    );
  }, [
    prefillSavedDraft,
    employee,
    employeeLoading,
    isValidating,
    freshData,
    initialAmount,
    amount,
    month,
  ]);
  React.useEffect(() => {
    setPreview(null);
    setMessage("");
  }, [employee, month, basis, amount, identifiers, pfChoice]);
  function open(ref: React.RefObject<HTMLDetailsElement>) {
    if (ref.current) {
      ref.current.open = true;
      ref.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
  const input = {
    employeeId: Number(employee),
    month,
    basis,
    amount: Number(amount),
    ...(pfChoice === undefined ? {} : { pfEnabled: pfChoice }),
    ...(identifiers ? { identifiers } : {}),
  };
  const openedPreview = React.useRef(false);
  const autoPreview = React.useRef(act);
  autoPreview.current = act;
  React.useEffect(() => {
    if (
      !previewOnOpen ||
      openedPreview.current ||
      employeeLoading ||
      isValidating ||
      error ||
      !Number(employee) ||
      !Number(amount) ||
      (!initialAmount && !draftOrigin)
    )
      return;
    openedPreview.current = true;
    void autoPreview.current("preview");
  }, [
    previewOnOpen,
    employeeLoading,
    isValidating,
    error,
    employee,
    amount,
    initialAmount,
    draftOrigin,
  ]);
  async function act(action: "preview" | "draft" | "approve") {
    if (action !== "approve") {
      setPreview(null);
    }
    setBusy(true);
    setMessage("");
    try {
      if (!employee) throw new Error("Select an employee.");
      if (!amount || !Number.isFinite(Number(amount)) || Number(amount) <= 0)
        throw new Error("Enter a positive monthly or annual amount.");
      if (action === "preview")
        setPreview(await simplePost<Preview>({ action, input }));
      if (action === "draft") {
        const result = await simplePost<{ id: number; preview: Preview }>({
          action,
          input,
        });
        setPreview(result.preview);
        setMessage(
          "Draft saved. It does not change approved pay or issue a payslip.",
        );
        await mutate();
      }
      if (action === "approve") {
        if (preview?.status !== "ready")
          throw new Error(
            "Complete the remaining checks and confirm the breakup.",
          );
        await simplePost({
          action,
          input,
          previewHash: preview.previewHash,
          confirmed: true,
        });
        setMessage(
          "Approved salary package saved. Choose Generate payslip below.",
        );
        setPreview(null);
        await mutate();
        onDone?.();
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Unable to process salary.");
    } finally {
      setBusy(false);
    }
  }
  async function pdf() {
    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "pdf", input, showPfDetails }),
      });
      if (!response.ok)
        throw new Error(
          (await response.json()).error || "Unable to download preview.",
        );
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `salary-preview-${employee}-${month}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Unable to download preview.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!data)
    return (
      <p role={error ? "alert" : "status"}>
        {error
          ? "Unable to load salary setup. Check salary-management access."
          : "Loading employees and saved salaries…"}
      </p>
    );
  const profile = employeeLoading
    ? undefined
    : data.profiles.find((p) => p.financial_year === fiscalYear(month));
  const companyChecksPending = companyBlockers(data.company?.facts, month);
  const employeeFactsConfirmed = Boolean(
    profile &&
    data.company &&
    Number(profile.setup_facts_id) === Number(data.company.id) &&
    (pfChoice === undefined || profile.details?.pfCovered === pfChoice),
  );
  const history = employeeLoading ? [] : data.history;
  return (
    <div className="space-y-5">
      <section className={UI.card} aria-label="CTC setup">
        <h2 className="text-lg font-semibold">Set employee salary</h2>
        <p className="my-2 text-sm">
          Enter any agreed monthly salary or annual CTC. Preview, save and
          generate a payslip.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <PayrollEmployeePicker
            employees={data.employees}
            value={employee}
            onChange={setEmployee}
            fixed={Boolean(fixedEmployee)}
          />
          <label className={UI.label}>
            Amount means
            <select
              className={UI.select}
              value={basis}
              onChange={(e) => setBasis(e.target.value as PackageBasis)}
            >
              {Object.entries(labels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className={UI.label}>
            Amount (₹)
            <input
              className={UI.input}
              type="number"
              min="0.01"
              step="0.01"
              placeholder="Enter your amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label className={UI.label}>
            Salary starts from
            <input
              className={UI.input}
              type="month"
              value={month}
              onChange={(e) => {
                monthEdited.current = true;
                setMonth(e.target.value);
              }}
            />
          </label>
        </div>
        <p className="mt-2 text-sm">
          This salary applies from the start month until the next saved salary
          change. Select individual payslip months above.
        </p>
        <p className="my-3 text-sm">
          {basis === "monthly_gross"
            ? "Employee deductions come out of this monthly amount. Employer costs are shown separately."
            : basis === "monthly_net"
              ? "The application works backwards from the amount the employee should receive for a fully paid month."
              : "The package includes applicable employer costs. Take-home is calculated separately."}
        </p>
        <details className="my-3">
          <summary className="cursor-pointer">
            Use a saved salary template (optional)
          </summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {data.templates.map((t) => (
              <button
                type="button"
                className={UI.secondaryButton}
                key={t.id}
                onClick={() => {
                  setBasis(t.input_basis);
                  setAmount(String(t.amount));
                }}
              >
                {t.name}
              </button>
            ))}
          </div>
        </details>
        {employee && !employeeLoading && (
          <fieldset className="my-3">
            <legend className="font-medium">Payslip details</legend>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {Object.entries({
                pan: ["PAN", history[0]?.pan],
                bankAccountNumber: [
                  "Bank account number",
                  history[0]?.bank_account_number,
                ],
              }).map(([key, [label, prior]]) => (
                <label className={UI.label} key={key}>
                  {label}
                  <input
                    className={UI.input}
                    value={identifiers?.[key] ?? prior ?? ""}
                    placeholder="Not saved"
                    onChange={(e) =>
                      setIdentifiers((old) => ({
                        ...old,
                        [key]:
                          key === "pan"
                            ? e.target.value.toUpperCase()
                            : e.target.value,
                      }))
                    }
                  />
                </label>
              ))}
            </div>
            <p className="mt-2 text-sm">
              These details appear on the preview and generated payslip. Leave
              blank if unavailable.
            </p>
            <details className="mt-2">
              <summary className="cursor-pointer">
                PF identifiers (optional)
              </summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {Object.entries({
                  uanNumber: ["UAN", history[0]?.uan_number],
                  pfNumber: ["PF number", history[0]?.pf_number],
                }).map(([key, [label, prior]]) => (
                  <label className={UI.label} key={key}>
                    {label}
                    <input
                      className={UI.input}
                      value={identifiers?.[key] ?? prior ?? ""}
                      onChange={(e) =>
                        setIdentifiers((old) => ({
                          ...old,
                          [key]: e.target.value,
                        }))
                      }
                    />
                  </label>
                ))}
              </div>
            </details>
          </fieldset>
        )}
        <label className="my-3 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            disabled={busy || employeeLoading}
            checked={
              pfChoice ??
              profile?.details?.pfCovered ??
              data?.company?.facts.pfRegistered ??
              true
            }
            onChange={(e) => setPfChoice(e.target.checked)}
          />
          PF contributions enabled for this salary
        </label>
        <p className="mb-3 text-xs">
          Turning PF off removes employee and employer PF from the proposal. An
          agreed take-home amount stays unchanged; gross and CTC are
          recalculated. This is separate from hiding PF/UAN identifiers.
        </p>
        {draftOrigin && (
          <p className="mb-3 text-sm" role="status">
            {draftOrigin}
          </p>
        )}
        {employeeLoading && (
          <p role="status">Loading selected employee’s salary details…</p>
        )}
        {error && (
          <p role="alert">
            Employee details could not be loaded.{" "}
            <button className="underline" onClick={() => void mutate()}>
              Retry
            </button>
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <button
            className={UI.primaryButton}
            disabled={busy || employeeLoading || Boolean(error)}
            onClick={() => void act("preview")}
          >
            Preview salary breakup
          </button>
          <button
            className={UI.secondaryButton}
            disabled={busy || employeeLoading || Boolean(error)}
            onClick={() => void act("draft")}
          >
            Save draft
          </button>
          {onCancel && (
            <button className={UI.secondaryButton} onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
        {message && (
          <p role="status" className="mt-3">
            {message}
          </p>
        )}
      </section>
      {preview && (
        <section className={UI.card} aria-label="Salary preview">
          <h3 className="font-semibold">
            {preview.status === "ready"
              ? "Salary breakup ready for approval"
              : "Indicative salary preview — draft only"}
          </h3>
          {preview.quote && (
            <>
              <div className="my-3 grid gap-3 sm:grid-cols-3">
                {[
                  ["Monthly gross", preview.quote.grossMonthly],
                  ["Estimated take-home", preview.quote.selected.net],
                  ["Annual CTC", preview.quote.ctcAnnual],
                  ["Monthly employer costs", preview.quote.cost.totalEmployer],
                  [
                    "Monthly deductions",
                    preview.quote.cost.gross - preview.quote.selected.net,
                  ],
                  ["Selected-month TDS", preview.quote.selected.monthlyTds],
                ].map(([label, value]) => (
                  <div key={String(label)}>
                    <p className="text-sm">{label}</p>
                    <strong>{currency(Number(value))}</strong>
                  </div>
                ))}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr>
                      <th>Salary component</th>
                      <th>Monthly amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries({
                      Basic: preview.quote.cost.basic,
                      HRA: preview.quote.cost.hra,
                      Allowance: preview.quote.cost.allowance,
                      "Employee PF": preview.quote.cost.employeePf,
                      "Professional tax": preview.quote.cost.professionalTax,
                      "Employee ESI": preview.quote.cost.employeeEsi,
                      TDS: preview.quote.selected.monthlyTds,
                    }).map(([label, value]) => (
                      <tr key={label}>
                        <td className="p-2">{label}</td>
                        <td>
                          {label === "Employee ESI" &&
                          preview.status !== "ready"
                            ? "Pending coverage check (estimate shown in totals)"
                            : currency(value)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <details className="my-3">
                <summary className="cursor-pointer">
                  Employer costs and both tax regimes
                </summary>
                {Object.entries(preview.quote.cost.benefits).map(
                  ([key, value]) => (
                    <p key={key}>
                      {employerCostLabels[key] || key}: {currency(value)}
                    </p>
                  ),
                )}
                {Object.entries(preview.quote.comparison).map(
                  ([key, value]) => (
                    <p key={key}>
                      {key === "new_regime" ? "New regime" : "Old regime"}:
                      annual tax {currency(value.annualTax)}; estimated
                      take-home {currency(value.net)}
                    </p>
                  ),
                )}
              </details>
              {preview.quote.takeHomeDifference !== null &&
                preview.quote.takeHomeDifference !== 0 && (
                  <p>
                    Difference from requested take-home:{" "}
                    {currency(preview.quote.takeHomeDifference)}. Check minimum
                    wages and rounding before approval.
                  </p>
                )}
              <label className="my-3 flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={showPfDetails}
                  disabled={busy}
                  onChange={(e) => setShowPfDetails(e.target.checked)}
                />
                Show PF/UAN details on draft payslip
              </label>
              <p className="mb-2 text-xs">
                PF deductions and net pay stay unchanged.
              </p>
              <button
                className={UI.secondaryButton}
                disabled={busy}
                onClick={() => void pdf()}
              >
                Download draft payslip preview
              </button>
            </>
          )}
          {preview.pending.length > 0 && (
            <div className="mt-3" aria-label="Remaining payroll checks">
              <h4 className="font-semibold">
                Complete these before approving payroll
              </h4>
              <p className="my-2 text-sm">
                Only the items below are still needed. Completed settings are
                kept when you change the payslip month.
              </p>
              <ul className="list-disc pl-5">
                {preview.pending.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              <div className="my-3 flex flex-wrap gap-3">
                {data.canApproveCompany &&
                  (companyChecksPending.length > 0 ||
                    preview.pending.some((p) =>
                      p.toLowerCase().includes("company payroll settings"),
                    )) && (
                    <button
                      className={UI.secondaryButton}
                      onClick={() => open(companyRef)}
                    >
                      Company payroll settings
                    </button>
                  )}
                <button
                  className={UI.secondaryButton}
                  onClick={() => open(employeeRef)}
                >
                  Employee payroll details
                </button>
              </div>
            </div>
          )}
          <details className="mt-3">
            <summary className="cursor-pointer text-sm">
              Calculation details
            </summary>
            {preview.assumptions.map((a) => (
              <p key={a} className="mt-2 text-sm">
                {a}
              </p>
            ))}
          </details>
          <p className="my-3 text-sm">
            Approving saves this salary from {month}. Following months use it
            until the next saved salary change.
          </p>
          <button
            className={UI.primaryButton}
            disabled={busy || preview.status !== "ready"}
            onClick={() => void act("approve")}
          >
            {busy ? "Saving…" : "Approve and save salary"}
          </button>
          {preview.status !== "ready" && (
            <p className="mt-2 text-sm">
              Complete the listed item, then the salary preview updates for
              approval.
            </p>
          )}
        </section>
      )}
      {!preview && (
        <section className={UI.card} aria-label="Salary approval">
          <h3 className="font-semibold">Approve salary before generation</h3>
          <p className="my-2 text-sm">
            Preview the breakup, complete any listed payroll checks and confirm
            the salary. Saving a draft alone does not enable final issuance.
          </p>
          <button
            type="button"
            className={UI.primaryButton}
            disabled={busy || employeeLoading || !employee || !Number(amount)}
            onClick={() => void act("preview")}
          >
            Preview salary to approve
          </button>
        </section>
      )}
      {employee && !employeeLoading && (
        <>
          <section className={UI.card} aria-label="Saved salary history">
            <h3 className="font-semibold">Saved salary packages</h3>
            {!history.length && (
              <p>No salary package saved yet. You can save a draft above.</p>
            )}
            {history.map((h) => (
              <div key={h.id} className="my-3 flex flex-wrap gap-3">
                <span>
                  {h.effective_from}: {currency(Number(h.ctc_annual))} annual
                  CTC
                  {!h.payroll_package &&
                    !h.agreed_breakup &&
                    !h.package_review &&
                    " · Needs review before issue"}
                </span>
                {h.payroll_package && (
                  <a
                    className="underline"
                    href={`/api/hrms/ctc/${employee}/breakup?structureId=${h.id}`}
                  >
                    CTC breakup PDF
                  </a>
                )}
                <a
                  className="underline"
                  href={`/hrms/employees/${employee}?tab=salary&salaryMonth=${h.effective_from.slice(0, 7)}`}
                >
                  {h.payroll_package || h.agreed_breakup || h.package_review
                    ? "Generate payslip"
                    : "Review salary & payslips"}
                </a>
              </div>
            ))}
            <details className="mt-3">
              <summary className="cursor-pointer">Saved drafts</summary>
              {data.drafts.map((d) => (
                <button
                  key={d.id}
                  className="my-2 block underline"
                  onClick={() => {
                    setMonth(d.input.month);
                    setBasis(d.input.basis);
                    setAmount(String(d.input.amount));
                    setPfChoice(d.input.pfEnabled);
                    setIdentifiers((d.input as any).identifiers ?? null);
                    setPreview(null);
                    setMessage(
                      "Draft loaded. Preview again to use current settings.",
                    );
                  }}
                >
                  {d.input.month} · {labels[d.input.basis]} ·{" "}
                  {currency(d.input.amount)} · Draft #{d.id}
                </button>
              ))}
            </details>
          </section>
          <details ref={employeeRef} className={UI.card + " scroll-mt-24"}>
            <summary className="cursor-pointer font-semibold">
              Employee payroll details — confirm once per tax year
            </summary>
            <p className="my-3 text-sm">
              {employeeFactsConfirmed
                ? `Employee details confirmed for ${fiscalYear(month)}. Confirm again only if these facts change.`
                : `Employee details need confirmation for ${fiscalYear(month)} and the current company settings.`}
            </p>
            <EmployeeFactsForm
              key={
                employee +
                "-" +
                month +
                "-" +
                (profile?.id || "new") +
                "-" +
                String(pfChoice)
              }
              employeeId={Number(employee)}
              month={month}
              existing={profile}
              pfRegistered={data.company?.facts.pfRegistered ?? true}
              proposedPfMember={pfChoice}
              companyChecksPending={companyChecksPending.length > 0}
              saved={async () => {
                setPreview(null);
                setMessage("Employee details saved. Preview the salary again.");
                await mutate();
                if (Number(amount) > 0) {
                  await act("preview");
                  setMessage(
                    "Employee details saved. Review the updated salary and select Approve and save salary.",
                  );
                }
              }}
            />
          </details>
        </>
      )}
      <details ref={companyRef} className={UI.card + " scroll-mt-24"}>
        <summary className="cursor-pointer font-semibold">
          Company payroll settings
        </summary>
        <p className="my-3 text-sm">
          Government PF, Telangana professional tax and salary-tax formulas are
          maintained by the application. Confirm your company facts once.
          Unfinished settings can be saved without approving payroll.
        </p>
        <p className="my-3 text-sm font-medium">
          {companyChecksPending.length
            ? `Company settings need attention for salary month ${month}. Saving incomplete facts keeps approval pending.`
            : `Company settings complete for salary month ${month}.`}
        </p>
        {data.canApproveCompany ? (
          <CompanyFactsForm
            key={data.company?.id || "new"}
            existing={data.company?.facts}
            saved={async () => {
              setPreview(null);
              setMessage(
                "Company facts saved. Outstanding facts remain visible in the preview.",
              );
              await mutate();
            }}
          />
        ) : (
          <p>Ask the workspace owner/admin to update company facts.</p>
        )}
        <details className="mt-3">
          <summary>View government rule sources</summary>
          <p className="text-sm">
            Rules: {data.ruleVersion}. Published tax years: FY 2025–26 and FY
            2026–27.
          </p>
          {data.ruleSources.map((s) => (
            <a
              key={s}
              className="my-2 block break-all underline"
              href={s}
              target="_blank"
              rel="noreferrer"
            >
              {s}
            </a>
          ))}
        </details>
      </details>
    </div>
  );
}
