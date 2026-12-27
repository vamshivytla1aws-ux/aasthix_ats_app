"use client";
import React from "react";
import useSWR from "swr";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import { DatePicker, MonthYearPicker } from "@/components/ui/DateTimeFields";
import OriginalFinanceHistory from "./OriginalFinanceHistory";
import FinanceInsightsPanel from "./FinanceInsightsPanel";
import { SkeletonShimmer } from "@/components/ui/MotionPrimitives";
import {
  Card,
  Table,
  Form,
  rupees,
  displayDate,
  today,
  type Data,
  type Action,
  type Field,
} from "./BookControls";
import {
  BankPanel,
  BackupPanel,
  BillingPanel,
  DocumentsPanel,
  JournalForm,
  ReviewPanel,
  SettingsPanel,
} from "./BookPanels";
const endpoint = "/api/finance/books";

function formatAuditDetail(detail: unknown): React.ReactNode {
  if (!detail || typeof detail !== "object") {
    return detail == null ? "—" : String(detail);
  }
  const entries = Object.entries(detail as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (entries.length === 0) return "—";
  return (
    <div className="flex flex-wrap gap-1.5 text-xs">
      {entries.slice(0, 8).map(([k, v]) => (
        <span
          key={k}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--ats-border)] bg-[var(--ats-bg-subtle)] px-1.5 py-0.5"
        >
          <span className="font-medium text-[var(--ats-text-muted)]">{k.replace(/_/g, " ")}:</span>
          <span className="text-[var(--ats-text)]">
            {typeof v === "object" ? JSON.stringify(v) : String(v)}
          </span>
        </span>
      ))}
    </div>
  );
}
const tabs = {
  dashboard: "Dashboard",
  partners: "Partners",
  partner_accounts: "Partner Accounts",
  investments: "Partner Investments",
  company_account: "Company Account",
  direct_others: "Partner-paid Expenses & Advances",
  ledger: "Ledger",
  import_audit: "Import & Audit",
  bills: "Income & Bills",
  reports: "Reports",
  settings: "Accounts & Settings",
};
type Tab = keyof typeof tabs;
const templates = {
  capital: "Capital contribution received",
  loan: "Partner loan received",
  withdrawal: "Capital withdrawal",
  repayment: "Partner loan repayment",
  partner_expense: "Partner-paid expense · reimbursement due",
  capital_expense: "Partner-paid expense · agreed capital",
  advance: "Advance to partner",
  advance_expense: "Expense against partner advance",
  reimbursement: "Reimburse partner",
  expense: "Company expense or asset purchase",
  income: "Income received",
  transfer: "Bank/cash transfer",
  opening: "Opening asset balance",
};
export default function FinanceBooks() {
  const [tab, setTab] = React.useState<Tab>("dashboard"),
    [preset, setPreset] = React.useState("financial_year");
  const now = today(),
    start = Number(now.slice(0, 4)) - (Number(now.slice(5, 7)) < 4 ? 1 : 0);
  const [year, setYear] = React.useState(String(start)),
    [from, setFrom] = React.useState(`${start}-04-01`),
    [to, setTo] = React.useState(now);
  const [month, setMonth] = React.useState(now.slice(0, 7)),
    [selectedPartner, setSelectedPartner] = React.useState(""),
    [selectedBank, setSelectedBank] = React.useState("");
  const [template, setTemplate] = React.useState("capital"),
    [search, setSearch] = React.useState(""),
    [report, setReport] = React.useState("annual");
  const [review, setReview] = React.useState<Data["reviews"][number] | null>(
      null,
    ),
    [editingPartner, setEditingPartner] = React.useState<
      Data["partners"][number] | null
    >(null);
  const [message, setMessage] = React.useState("");
  const [importingOriginal, setImportingOriginal] = React.useState(false);
  const [ledgerAccount, setLedgerAccount] = React.useState("");
  const query = new URLSearchParams({ preset, year, month, from, to });
  const { data, error, mutate } = useSWR<Data>(
    endpoint + "?" + query,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  React.useEffect(() => {
    const selected = new URLSearchParams(window.location.search).get("tab");
    if (selected && selected in tabs) setTab(selected as Tab);
  }, []);
  function selectTab(value: Tab) {
    setTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url);
  }
  const send: Action = async (body) => {
    const result = await apiFetchJson(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setMessage("Saved. Finance records refreshed.");
    await mutate();
    return result;
  };
  if (error)
    return (
      <Card title="Finance">
        <p role="alert">
          Unable to load Finance. The update may be awaiting its database
          migration.
        </p>
        <button
          className={UI.secondaryButton + " mt-3"}
          onClick={() => void mutate()}
        >
          Try again
        </button>
      </Card>
    );
  if (!data) {
    return (
      <div className="space-y-4 p-4">
        <SkeletonShimmer className="h-8 w-44" />
        <div className="grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 space-y-2">
              <SkeletonShimmer className="h-3 w-28" />
              <SkeletonShimmer className="h-7 w-20" />
            </div>
          ))}
        </div>
        <SkeletonShimmer className="h-52 w-full rounded-xl" />
      </div>
    );
  }
  if (!data.initialized)
    return (
      <ModulePageFrame
        title="Finance"
        subtitle="Activate bookkeeping after verifying the database backup."
      >
        <Form
          title="Initialize bookkeeping"
          action={send}
          fields={[
            { name: "backupReference", label: "Verified backup reference" },
          ]}
          base={{ action: "initialize" }}
          enabled={data.access?.owner}
          submitLabel="Initialize and archive existing records"
        >
          <p className="mt-3 text-sm">
            Initialization preserves original Finance records and creates a
            review item for each transaction.
          </p>
        </Form>
      </ModulePageFrame>
    );
  const accountOptions = data.accounts.map((a) => ({
    value: String(a.id),
    label: `${a.code} · ${a.name}`,
  }));
  const bankOptions = data.accounts
    .filter((a) => a.is_bank)
    .map((a) => ({ value: String(a.id), label: a.name }));
  const partnerOptions = data.partners.map((p) => ({
    value: String(p.id),
    label: p.name + (p.is_active ? "" : " (inactive)"),
  }));
  const costOptions = data.accounts
    .filter(
      (a) =>
        ["expense", "asset"].includes(a.account_type) &&
        !a.is_bank &&
        !a.partner_id,
    )
    .map((a) => ({ value: String(a.id), label: a.name }));
  const partner = data.partners.find((p) => String(p.id) === selectedPartner);
  const originalPartner = data.originalSummary.partners.find(
    (p) => p.id === partner?.id,
  );
  const originalImport = data.config?.settings?.originalHistoryImport as
    { rowCount: number; firstDate: string; lastDate: string } | undefined;
  const originalsInPeriod = originalImport
    ? data.reviews.filter(
        ({ original }) =>
          original.tx_date >= data.range.from &&
          original.tx_date <= data.range.to,
      )
    : [];
  const showOriginals = (rows: typeof originalsInPeriod, partnerId?: number) =>
    originalImport && (
      <OriginalFinanceHistory
        rows={rows}
        partners={data.partners}
        showAllocation={partnerId}
        exportUrl={endpoint + "?report=original-history&export=json"}
      />
    );
  async function importOriginalHistory() {
    setImportingOriginal(true);
    try {
      const result = (await send({
        action: "import_original_history",
        idempotencyKey: "finance-original-history",
      })) as { rowCount: number };
      setPreset("full");
      setMessage(`Imported ${result.rowCount} original transactions.`);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to import original transactions.",
      );
    } finally {
      setImportingOriginal(false);
    }
  }
  const periodLines = data.lines.filter(
    (l) =>
      (!ledgerAccount || String(l.account_id) === ledgerAccount) &&
      (!search ||
        [l.narration, l.reference, l.account_name, l.voucherId]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase())),
  );
  const exportUrl = (format: string, kind = report) =>
    endpoint +
    "?" +
    new URLSearchParams({
      ...Object.fromEntries(query),
      export: format,
      report: kind,
      partnerId: selectedPartner,
      ...(kind === "ledger" ? { search, accountId: ledgerAccount } : {}),
    });
  const exports = (kind = report) => (
    <div className="flex gap-3">
      <a className={UI.secondaryButton} href={exportUrl("csv", kind)}>
        Export CSV
      </a>
      <a className={UI.secondaryButton} href={exportUrl("pdf", kind)}>
        Export PDF
      </a>
    </div>
  );
  const accountLink = (id: number | string, name: string) => (
    <button
      className="underline"
      onClick={() => {
        setLedgerAccount(String(id));
        setSearch("");
        selectTab("ledger");
      }}
    >
      {name}
    </button>
  );
  const partnerField: Field = {
    name: "partnerId",
    label: "Partner",
    type: "select",
    options: partnerOptions,
    value: review?.original.partner_id
      ? String(review.original.partner_id)
      : selectedPartner,
  };
  const bankField: Field = {
    name: "bankAccountId",
    label: "Bank or cash account",
    type: "select",
    options: bankOptions,
    value: selectedBank,
  };
  const fields: Field[] = [
    {
      name: "date",
      label: "Transaction date",
      type: "date",
      value: review?.original.tx_date || today(),
    },
    {
      name: "amountMinor",
      label: "Amount (₹)",
      type: "amount",
      value: review ? String(Number(review.original.total_minor) / 100) : "",
    },
    {
      name: "narration",
      label: "Description",
      value: review?.original.description || "",
    },
    { name: "reference", label: "Payment / voucher reference", optional: true },
  ];
  if (
    [
      "capital",
      "loan",
      "withdrawal",
      "repayment",
      "partner_expense",
      "capital_expense",
      "advance",
      "advance_expense",
      "reimbursement",
    ].includes(template)
  )
    fields.push(partnerField);
  if (
    ![
      "partner_expense",
      "capital_expense",
      "advance_expense",
      "opening",
    ].includes(template)
  )
    fields.push(bankField);
  if (
    [
      "expense",
      "partner_expense",
      "capital_expense",
      "advance_expense",
    ].includes(template)
  )
    fields.push({
      name: "categoryAccountId",
      label: "Expense or asset account",
      type: "select",
      options: costOptions,
    });
  if (["transfer", "opening"].includes(template))
    fields.push({
      name: "destinationAccountId",
      label: template === "transfer" ? "Receiving account" : "Asset account",
      type: "select",
      options: template === "transfer" ? bankOptions : accountOptions,
    });
  if (review)
    fields.push(
      {
        name: "resolutionNote",
        label: "Classification and any date correction reason",
        type: "textarea",
      },
      {
        name: "independentSource",
        label: "Classify only this source after reviewing its links",
        type: "checkbox",
      },
    );
  const entryForm = (
    <>
      <label className={UI.label}>
        Entry type
        <select
          className={UI.select}
          value={template}
          onChange={(event) => setTemplate(event.target.value)}
        >
          <option value="">Choose the accounting treatment</option>
          {Object.entries(templates).map(([key, label]) => (
            <option value={key} key={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {review && (
        <p className="my-3 text-sm">
          Classifying source {review.source_id}. Original date{" "}
          {displayDate(review.original.tx_date)}. Linked receipt rows are
          checked together.
        </p>
      )}
      <Form
        key={template + "-" + (review?.id || "new")}
        title={review ? "Review historical entry" : "Record an entry"}
        action={send}
        fields={fields}
        base={{
          action: "entry",
          template,
          ...(review ? { reviewId: Number(review.id) } : {}),
        }}
        enabled={data.access.post && Boolean(template)}
        submitLabel="Post balanced voucher"
        onDone={() => setReview(null)}
      />
      {review && (
        <button className={UI.secondaryButton} onClick={() => setReview(null)}>
          Cancel classification
        </button>
      )}
    </>
  );
  return (
    <ModulePageFrame
      title="Finance"
      subtitle="Partner accounts and company bookkeeping. All amounts are in INR."
    >
      {message && (
        <p
          role="status"
          className="mb-4 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-[#0d3b38] dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-100"
        >
          {message}
        </p>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <label className={UI.label}>
          Reporting period
          <select
            className={UI.select}
            value={preset}
            onChange={(e) => setPreset(e.target.value)}
          >
            <option value="financial_year">Financial year · April–March</option>
            <option value="yearly">Calendar year</option>
            <option value="monthly">Month</option>
            <option value="custom">Custom dates</option>
            <option value="full">All records through today</option>
          </select>
        </label>
        {["financial_year", "yearly"].includes(preset) && (
          <label className={UI.label}>
            {preset === "financial_year"
              ? "Financial year starts"
              : "Calendar year"}
            <select
              className={UI.select}
              value={year}
              onChange={(e) => setYear(e.target.value)}
            >
              {Array.from(
                { length: start + 6 - 2000 },
                (_, index) => start + 5 - index,
              ).map((option) => (
                <option key={option} value={option}>
                  {preset === "financial_year"
                    ? `FY ${option}-${String(option + 1).slice(-2)}`
                    : option}
                </option>
              ))}
            </select>
          </label>
        )}
        {preset === "monthly" && (
          <div>
            <label className={UI.label} htmlFor="finance-report-month">
              Month
            </label>
            <MonthYearPicker
              id="finance-report-month"
              value={month}
              onChange={setMonth}
            />
          </div>
        )}
        {preset === "custom" && (
          <>
            <div>
              <label className={UI.label} htmlFor="finance-report-from">
                From
              </label>
              <DatePicker
                id="finance-report-from"
                aria-label="From"
                required
                value={from}
                max={to}
                onChange={(date) => {
                  if (date) setFrom(date);
                }}
              />
            </div>
            <div>
              <label className={UI.label} htmlFor="finance-report-to">
                To
              </label>
              <DatePicker
                id="finance-report-to"
                aria-label="To"
                required
                value={to}
                min={from}
                onChange={(date) => {
                  if (date) setTo(date);
                }}
              />
            </div>
          </>
        )}
      </div>
      {data.provisional && (
        <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          Reports are provisional. {data.unresolved} original source rows need
          classification for bookkeeping reports.{" "}
          {originalImport
            ? "Imported original transactions are available in the Finance tabs."
            : "Original transactions can be imported from Import & Audit."}
        </p>
      )}
      <nav
        className="mb-5 flex gap-2 overflow-x-auto pb-2"
        aria-label="Finance sections"
      >
        {Object.entries(tabs).map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-current={tab === key ? "page" : undefined}
            className={
              (tab === key ? UI.primaryButton : UI.secondaryButton) +
              " shrink-0"
            }
            onClick={() => selectTab(key as Tab)}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="space-y-5">
        {tab === "dashboard" && (
          <>
            <FinanceInsightsPanel />
            {originalImport ? (
              <>
                <Card title={`Original Finance totals · ${data.range.label}`}>
                  <p className="mb-3 text-sm">
                    {data.originalSummary.rowCount} imported transactions in
                    this period.
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {(
                      [
                        [
                          "Recorded opening balance",
                          data.originalSummary.openingMinor,
                          "company_account",
                        ],
                        [
                          "Recorded company balance",
                          data.originalSummary.bankAsOf
                            ? data.originalSummary.closingMinor
                            : null,
                          "company_account",
                        ],
                        [
                          "Company account money in",
                          data.originalSummary.creditsMinor,
                          "company_account",
                        ],
                        [
                          "Company account money out",
                          data.originalSummary.debitsMinor,
                          "company_account",
                        ],
                        [
                          "Original amount labelled invested",
                          data.originalSummary.investedMinor,
                          "partner_accounts",
                        ],
                      ] as const
                    ).map(([label, amount, next]) => (
                      <button
                        type="button"
                        key={label}
                        className="rounded-lg border border-[var(--ats-border)] p-3 text-left"
                        onClick={() => selectTab(next)}
                      >
                        <span className="block text-sm">{label}</span>
                        <strong className="mt-2 block text-xl">
                          {amount === null ? "Not recorded" : rupees(amount)}
                        </strong>
                        {label === "Recorded company balance" &&
                          data.originalSummary.bankAsOf && (
                            <span className="block text-xs text-[var(--ats-text-muted)]">
                              Last entry{" "}
                              {displayDate(data.originalSummary.bankAsOf)}
                            </span>
                          )}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={UI.secondaryButton + " mt-3"}
                    onClick={() => {
                      setPreset("full");
                      setSearch("");
                      selectTab("ledger");
                    }}
                  >
                    View all {originalImport.rowCount} original transactions
                  </button>
                </Card>
                <Card title="Original amounts by partner">
                  <Table
                    headers={[
                      "Partner",
                      "Selected period",
                      "All imported history",
                      "View",
                    ]}
                    rows={data.originalSummary.partners.map((partner) => [
                      partner.name,
                      rupees(partner.periodMinor),
                      rupees(partner.amountMinor),
                      <button
                        key={partner.id}
                        type="button"
                        className="underline"
                        onClick={() => {
                          setSelectedPartner(String(partner.id));
                          selectTab("partner_accounts");
                        }}
                      >
                        Statement
                      </button>,
                    ])}
                  />
                </Card>
              </>
            ) : (
              data.provisional && (
                <Card title="Original records awaiting review">
                  <p className="mb-3 text-sm">
                    Original all-history figures from the archive.
                  </p>
                  <p>
                    Legacy amount labelled invested{" "}
                    <strong>{rupees(data.legacyTotals.investedMinor)}</strong>
                  </p>
                  <p>
                    Legacy recorded company balance{" "}
                    <strong>{rupees(data.legacyTotals.bankMinor)}</strong>
                  </p>
                </Card>
              )
            )}
            <details className={UI.card + " space-y-4"} open={!originalImport}>
              <summary className="cursor-pointer font-semibold">
                Posted bookkeeping
              </summary>
              <Card title={data.range.label}>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {(
                    [
                      [
                        "Opening cash/bank",
                        data.totals.bankOpeningMinor,
                        "company_account",
                      ],
                      [
                        "Closing cash/bank",
                        data.totals.bankClosingMinor,
                        "company_account",
                      ],
                      ["Income", data.totals.incomeMinor, "reports"],
                      ["Expenses", data.totals.expenseMinor, "reports"],
                    ] as const
                  ).map(([label, value, next]) => (
                    <button
                      className="rounded-lg border border-[var(--ats-border)] p-3 text-left"
                      key={label}
                      onClick={() => {
                        setReport("profit");
                        selectTab(next);
                      }}
                    >
                      <span className="block text-sm">{label}</span>
                      <strong className="mt-2 block text-xl">
                        {rupees(value)}
                      </strong>
                    </button>
                  ))}
                </div>
              </Card>
              <Card title="Partner balances">
                <Table
                  headers={[
                    "Partner",
                    "Capital balance",
                    "Loan balance",
                    "Reimbursements due",
                    "Advances",
                    "View",
                  ]}
                  rows={data.partners.map((p) => [
                    p.name,
                    ...["CAPITAL_", "LOAN_", "DUE_", "ADVANCE_"].map((code) =>
                      rupees(
                        p.accounts
                          .filter((a) => a.code.startsWith(code))
                          .reduce(
                            (s, a) =>
                              s +
                              (code === "ADVANCE_"
                                ? a.closingMinor
                                : -a.closingMinor),
                            0,
                          ),
                      ),
                    ),
                    <button
                      key={p.id}
                      className="underline"
                      onClick={() => {
                        setSelectedPartner(String(p.id));
                        selectTab("partner_accounts");
                      }}
                    >
                      Statement
                    </button>,
                  ])}
                />
              </Card>
              <Card title="Receivables and payables">
                <Table
                  headers={["Type", "Outstanding"]}
                  rows={["invoice", "bill"].map((kind) => [
                    kind === "invoice"
                      ? "Customer receivables"
                      : "Supplier payables",
                    rupees(
                      data.documents
                        .filter((d) => d.kind === kind)
                        .reduce((s, d) => s + d.outstandingMinor, 0),
                    ),
                  ])}
                />
              </Card>
            </details>
          </>
        )}
        {tab === "partners" && (
          <>
            <Table
              headers={["Partner", "Status", "Joined", "Action"]}
              rows={data.partners.map((p) => [
                p.name,
                p.is_active ? "Active" : "Inactive",
                p.joined_at || "Not added",
                <button
                  key={p.id}
                  className="underline"
                  disabled={!data.access.manage}
                  onClick={() => setEditingPartner(p)}
                >
                  Edit profile
                </button>,
              ])}
            />
            <Form
              key={editingPartner?.id || "new-partner"}
              title={editingPartner ? "Edit partner" : "Add partner"}
              action={send}
              enabled={data.access.manage}
              base={{
                action: "partner",
                ...(editingPartner ? { partnerId: editingPartner.id } : {}),
              }}
              fields={[
                {
                  name: "name",
                  label: "Partner name",
                  value: editingPartner?.name,
                },
                {
                  name: "email",
                  label: "Email",
                  value: editingPartner?.email || "",
                  optional: true,
                },
                {
                  name: "roleLabel",
                  label: "Role",
                  value: editingPartner?.role_label || "",
                  optional: true,
                },
                {
                  name: "joinedAt",
                  label: "Joined date",
                  type: "date",
                  value: editingPartner?.joined_at || "",
                  optional: true,
                },
                {
                  name: "active",
                  label: "Active partner",
                  type: "checkbox",
                  value: editingPartner
                    ? String(editingPartner.is_active)
                    : "true",
                },
              ]}
              onDone={() => setEditingPartner(null)}
            />
            {editingPartner && (
              <button
                className={UI.secondaryButton}
                onClick={() => setEditingPartner(null)}
              >
                Cancel edit
              </button>
            )}
          </>
        )}
        {tab === "partner_accounts" && (
          <>
            <label className={UI.label}>
              Partner
              <select
                className={UI.select}
                value={selectedPartner}
                onChange={(e) => setSelectedPartner(e.target.value)}
              >
                <option value="">Select partner</option>
                {partnerOptions.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            {partner && (
              <>
                <Card title={partner.name}>
                  <p className="mb-3 text-sm">
                    Balances use the company&apos;s books. A credit increases
                    the amount attributable to the partner.
                  </p>
                  <div className="mb-4 grid gap-3 sm:grid-cols-4">
                    {[
                      ["Opening", partner.openingMinor],
                      ["Debits", partner.debitMinor],
                      ["Credits", partner.creditMinor],
                      ["Closing", partner.closingMinor],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <p className="text-sm">{label}</p>
                        <strong>{rupees(value)}</strong>
                      </div>
                    ))}
                  </div>
                  {exports("partner")}
                  <Table
                    headers={[
                      "Date",
                      "Voucher",
                      "Description",
                      "Account",
                      "Debit",
                      "Credit",
                      "Running balance",
                    ]}
                    rows={partner.rows.map((l) => [
                      displayDate(l.voucher_date),
                      l.voucherId,
                      l.narration,
                      l.account_name,
                      rupees(l.debitMinor),
                      rupees(l.creditMinor),
                      rupees(l.runningMinor),
                    ])}
                  />
                </Card>
                <Card title="Yearly contributions">
                  <p className="mb-3 text-sm">
                    Capital includes expenses explicitly agreed as capital.
                    Personally paid expenses provide an additional breakdown.
                  </p>
                  <Table
                    headers={[
                      "Financial year",
                      "Capital introduced",
                      "Loans advanced",
                      "Personally paid expenses",
                      "Returned / reimbursed",
                    ]}
                    rows={partner.annual.map((a) => [
                      a.year,
                      rupees(a.capitalMinor),
                      rupees(a.loansMinor),
                      rupees(a.personallyPaidMinor),
                      rupees(a.returnsMinor),
                    ])}
                  />
                </Card>
                <Card title="Original yearly investment amounts">
                  <p className="mb-3 text-sm">
                    Original amount labelled invested for {data.range.label}{" "}
                    <strong>{rupees(originalPartner?.periodMinor || 0)}</strong>
                    . Financial years below run through{" "}
                    {displayDate(data.range.to)}.
                  </p>
                  <Table
                    headers={[
                      "Financial year",
                      "Original amount labelled invested",
                    ]}
                    rows={partner.legacyAnnual.map((row) => [
                      row.year,
                      rupees(row.amountMinor),
                    ])}
                  />
                </Card>
                {showOriginals(
                  originalsInPeriod.filter(
                    ({ original }) =>
                      Number(original.partner_id) === partner.id ||
                      (original.payments_json || []).some(
                        (payment: { partnerId: number }) =>
                          Number(payment.partnerId) === partner.id,
                      ) ||
                      (original.shares_json || []).some(
                        (share: { partnerId: number }) =>
                          Number(share.partnerId) === partner.id,
                      ),
                  ),
                  partner.id,
                )}
                <Card title="Recorded agreements">
                  <Table
                    headers={[
                      "From",
                      "To",
                      "Commitment",
                      "Contributed",
                      "Outstanding",
                      "Agreed ownership",
                      "Agreed profit share",
                      "Agreement note",
                    ]}
                    rows={partner.agreements.map((a) => [
                      displayDate(a.from_date),
                      displayDate(a.to_date),
                      rupees(a.commitment_minor),
                      rupees(a.contributedMinor),
                      rupees(a.outstandingMinor),
                      a.ownership_basis_points === null
                        ? "Not recorded"
                        : `${a.ownership_basis_points / 100}%`,
                      a.profit_share_basis_points === null
                        ? "Not recorded"
                        : `${a.profit_share_basis_points / 100}%`,
                      a.note,
                    ])}
                  />
                </Card>
                <Form
                  title="Record contribution agreement"
                  action={send}
                  enabled={data.access.manage}
                  base={{ action: "agreement", partnerId: partner.id }}
                  fields={[
                    { name: "from", label: "Effective from", type: "date" },
                    { name: "to", label: "Effective to", type: "date" },
                    {
                      name: "amountMinor",
                      label: "Agreed capital commitment (₹)",
                      type: "amount",
                    },
                    {
                      name: "ownershipBasisPoints",
                      label: "Agreed ownership (%)",
                      type: "amount",
                      optional: true,
                    },
                    {
                      name: "profitShareBasisPoints",
                      label: "Agreed profit share (%)",
                      type: "amount",
                      optional: true,
                    },
                    {
                      name: "note",
                      label: "Agreement details",
                      type: "textarea",
                    },
                  ]}
                />
              </>
            )}
          </>
        )}
        {tab === "investments" && (
          <>
            {showOriginals(
              originalsInPeriod.filter(
                ({ original }) => original.kind === "partner_investment",
              ),
            )}
            {entryForm}
          </>
        )}
        {tab === "direct_others" && (
          <>
            {showOriginals(
              originalsInPeriod.filter(({ original }) =>
                ["expense", "direct_others_account_entry"].includes(
                  original.kind,
                ),
              ),
            )}
            {entryForm}
          </>
        )}
        {tab === "company_account" && (
          <>
            {originalImport && (
              <Card title={`Original company account · ${data.range.label}`}>
                <p className="mb-3 text-sm">
                  These totals use the original Company Account entries. The
                  history below also shows archived bank statement rows.
                </p>
                <Table
                  headers={[
                    "Opening balance",
                    "Credits (money in)",
                    "Debits (money out)",
                    "Closing balance",
                  ]}
                  rows={[
                    [
                      rupees(data.originalSummary.openingMinor),
                      rupees(data.originalSummary.creditsMinor),
                      rupees(data.originalSummary.debitsMinor),
                      data.originalSummary.bankAsOf
                        ? rupees(data.originalSummary.closingMinor)
                        : "Not recorded",
                    ],
                  ]}
                />
              </Card>
            )}
            {showOriginals(
              originalsInPeriod.filter(({ original }) =>
                [
                  "company_account_entry",
                  "company_inflow",
                  "company_expense",
                ].includes(original.kind),
              ),
            )}
            <Card title="Bank and cash accounts">
              <Table
                headers={[
                  "Account",
                  "Opening",
                  "Money in",
                  "Money out",
                  "Closing",
                ]}
                rows={data.accounts
                  .filter((a) => a.is_bank)
                  .map((a) => [
                    a.name,
                    rupees(a.openingMinor),
                    rupees(a.debitMinor),
                    rupees(a.creditMinor),
                    rupees(a.closingMinor),
                  ])}
              />
            </Card>
            {entryForm}
            <BankPanel
              data={data}
              send={send}
              selectedBank={selectedBank}
              setSelectedBank={setSelectedBank}
              bankOptions={bankOptions}
            />
          </>
        )}
        {tab === "ledger" && (
          <>
            {showOriginals(
              originalsInPeriod.filter(
                ({ source_id, original }) =>
                  !search ||
                  [
                    source_id,
                    original.description,
                    original.tx_id,
                    original.category,
                  ]
                    .join(" ")
                    .toLowerCase()
                    .includes(search.toLowerCase()),
              ),
            )}
            <label className={UI.label}>
              Account
              <select
                className={UI.select}
                value={ledgerAccount}
                onChange={(e) => setLedgerAccount(e.target.value)}
              >
                <option value="">All accounts</option>
                {data.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={UI.label}>
              Search vouchers, accounts or references
              <input
                className={UI.input}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            {exports("ledger")}
            <Table
              headers={[
                "Date",
                "Voucher",
                "Kind",
                "Description",
                "Account",
                "Debit",
                "Credit",
              ]}
              rows={periodLines.map((l) => [
                displayDate(l.voucher_date),
                l.voucherId,
                l.kind,
                l.narration,
                l.account_name,
                rupees(l.debitMinor),
                rupees(l.creditMinor),
              ])}
            />
            <JournalForm
              data={data}
              send={send}
              accountOptions={accountOptions}
            />
            <Form
              title="Reverse a posted voucher"
              action={send}
              enabled={data.access.post}
              base={{ action: "reverse" }}
              fields={[
                {
                  name: "id",
                  label: "Voucher",
                  type: "select",
                  options: Array.from(
                    new Map(
                      data.lines
                        .filter((l) => !l.reverses_id)
                        .map((l) => [
                          l.voucherId,
                          {
                            value: String(l.voucherId),
                            label: `${l.voucherId} · ${l.narration}`,
                          },
                        ]),
                    ).values(),
                  ),
                },
                { name: "date", label: "Reversal date", type: "date" },
                { name: "note", label: "Reason", type: "textarea" },
              ]}
            />
          </>
        )}
        {tab === "bills" && (
          <BillingPanel data={data} send={send} bankField={bankField} />
        )}
        {tab === "reports" && (
          <>
            <label className={UI.label}>
              Report
              <select
                className={UI.select}
                value={report}
                onChange={(e) => setReport(e.target.value)}
              >
                {Object.entries({
                  trial: "Trial balance",
                  profit: "Profit and loss",
                  balance: "Balance sheet",
                  annual: "Partner yearly comparison",
                  ...(originalImport
                    ? {
                        "company-yearly":
                          "Company account yearly credits and debits",
                      }
                    : {}),
                  cash: "Posted cash / bank book",
                  ageing: "Receivables and payables ageing",
                  tax: "GST and TDS register",
                  reconciliation: "Historical reconciliation",
                }).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {exports()}
            {report === "annual" ? (
              <Card title="Partner investments by financial year">
                <p className="mb-3 text-sm">
                  April to March, through {displayDate(data.range.to)}. The
                  original investment column uses the same allocations as the
                  dashboard.
                </p>
                <Table
                  headers={[
                    "Partner",
                    "Year",
                    "Original labelled investment",
                    "Capital",
                    "Loans",
                    "Personally paid",
                    "Returned",
                  ]}
                  rows={data.partners.flatMap((p) =>
                    Array.from(
                      new Set([
                        ...p.annual.map((a) => a.year),
                        ...p.legacyAnnual.map((a) => a.year),
                      ]),
                    )
                      .sort()
                      .map((year) => {
                        const a = p.annual.find((a) => a.year === year);
                        return [
                          p.name,
                          year,
                          rupees(
                            p.legacyAnnual.find((a) => a.year === year)
                              ?.amountMinor || 0,
                          ),
                          rupees(a?.capitalMinor || 0),
                          rupees(a?.loansMinor || 0),
                          rupees(a?.personallyPaidMinor || 0),
                          rupees(a?.returnsMinor || 0),
                        ];
                      }),
                  )}
                />
              </Card>
            ) : report === "company-yearly" ? (
              <Card title="Original company account by financial year">
                <p className="mb-3 text-sm">
                  April to March, through {displayDate(data.range.to)}.
                </p>
                <Table
                  headers={[
                    "Financial year",
                    "Opening balance",
                    "Credits (money in)",
                    "Debits (money out)",
                    "Closing balance",
                  ]}
                  rows={data.originalBankAnnual.map((year) => [
                    year.year,
                    rupees(year.openingMinor),
                    rupees(year.creditsMinor),
                    rupees(year.debitsMinor),
                    rupees(year.closingMinor),
                  ])}
                />
              </Card>
            ) : report === "ageing" ? (
              <Table
                headers={[
                  "Party",
                  "Reference",
                  "Type",
                  "Due",
                  "Outstanding",
                  "Days past due",
                  "Status",
                ]}
                rows={data.documents.map((d) => [
                  d.counterparty,
                  d.number,
                  d.kind,
                  displayDate(d.due_date),
                  rupees(d.outstandingMinor),
                  d.outstandingMinor ? d.daysPastDue : 0,
                  d.overdue
                    ? "Overdue"
                    : d.outstandingMinor
                      ? "Open"
                      : "Settled",
                ])}
              />
            ) : report === "reconciliation" ? (
              <ReviewPanel
                data={data}
                onClassify={(item) => {
                  setReview(item);
                  setTemplate("");
                  selectTab("investments");
                }}
              />
            ) : report === "cash" || report === "tax" ? (
              <>
                <Card
                  title={
                    report === "cash"
                      ? "Posted cash and bank entries"
                      : "Posted tax entries"
                  }
                >
                  <Table
                    headers={[
                      "Date",
                      "Voucher",
                      "Account",
                      "Description",
                      "Debit",
                      "Credit",
                    ]}
                    rows={data.lines
                      .filter((l) =>
                        report === "cash"
                          ? l.is_bank
                          : ["GST_IN", "GST_OUT", "TDS_IN", "TDS_OUT"].includes(
                              l.code,
                            ),
                      )
                      .map((l) => [
                        displayDate(l.voucher_date),
                        l.voucherId,
                        l.account_name,
                        l.narration,
                        rupees(l.debitMinor),
                        rupees(l.creditMinor),
                      ])}
                  />
                </Card>
              </>
            ) : (
              <Card
                title={
                  report === "profit"
                    ? "Profit and loss"
                    : report === "balance"
                      ? "Balance sheet"
                      : "Trial balance"
                }
              >
                <Table
                  headers={[
                    "Account",
                    "Type",
                    "Opening",
                    "Debit",
                    "Credit",
                    "Closing Dr/(Cr)",
                  ]}
                  rows={data.accounts
                    .filter(
                      (a) =>
                        report === "trial" ||
                        (report === "profit"
                          ? ["income", "expense"].includes(a.account_type)
                          : ["asset", "liability", "equity"].includes(
                              a.account_type,
                            )),
                    )
                    .map((a) => [
                      accountLink(a.id, a.name),
                      a.account_type,
                      report === "profit" ? "—" : rupees(a.openingMinor),
                      rupees(a.debitMinor),
                      rupees(a.creditMinor),
                      rupees(
                        report === "profit"
                          ? a.debitMinor - a.creditMinor
                          : a.closingMinor,
                      ),
                    ])}
                />
                {report === "profit" && (
                  <p className="mt-3 font-semibold">
                    Profit / (loss) for this period{" "}
                    {rupees(data.totals.profitMinor)}
                  </p>
                )}
                {report === "trial" && (
                  <p className="mt-3 font-semibold">
                    Period debits{" "}
                    {rupees(
                      data.accounts.reduce((sum, a) => sum + a.debitMinor, 0),
                    )}{" "}
                    · Period credits{" "}
                    {rupees(
                      data.accounts.reduce((sum, a) => sum + a.creditMinor, 0),
                    )}
                  </p>
                )}
                {report === "balance" && (
                  <p className="mt-3">
                    Assets {rupees(data.totals.assetsMinor)} · Liabilities{" "}
                    {rupees(data.totals.liabilitiesMinor)} · Capital{" "}
                    {rupees(data.totals.equityMinor)} · Accumulated earnings{" "}
                    {rupees(data.totals.retainedMinor)}
                  </p>
                )}
              </Card>
            )}
          </>
        )}
        {tab === "import_audit" && (
          <>
            <Card title="Import original Finance history">
              {originalImport ? (
                <>
                  <p className="mb-3 text-sm">
                    {originalImport.rowCount} source rows imported from{" "}
                    {displayDate(originalImport.firstDate)} through{" "}
                    {displayDate(originalImport.lastDate)}.
                  </p>
                  <button
                    type="button"
                    className={UI.secondaryButton}
                    onClick={() => {
                      setPreset("full");
                      setSearch("");
                      selectTab("ledger");
                    }}
                  >
                    View imported transactions
                  </button>
                </>
              ) : (
                <>
                  <p className="mb-3 text-sm">
                    Bring {data.reviews.length} archived rows into the Finance
                    tabs with their original dates, amounts and repeated
                    entries. Posting a bookkeeping voucher is a separate action.
                  </p>
                  <button
                    type="button"
                    className={UI.primaryButton}
                    disabled={
                      !data.access.owner ||
                      importingOriginal ||
                      !data.reviews.length
                    }
                    onClick={() => void importOriginalHistory()}
                  >
                    {importingOriginal
                      ? "Importing…"
                      : "Import original transactions"}
                  </button>
                </>
              )}
            </Card>
            <Card title="Archived legacy contribution totals">
              <p className="mb-3 text-sm">
                Compare these original totals with reviewed capital, loan and
                reimbursement classifications.
              </p>
              <Table
                headers={["Partner", "Legacy amount labelled invested"]}
                rows={data.legacyPartners.map((p) => [
                  p.name,
                  rupees(p.amountMinor),
                ])}
              />
            </Card>
            <ReviewPanel
              data={data}
              onClassify={(item) => {
                setReview(item);
                setTemplate("");
                selectTab("investments");
              }}
            />
            <BackupPanel
              enabled={data.access.owner}
              notify={setMessage}
              refresh={() => mutate()}
            />
            <Card title="Audit history">
              <Table
                headers={["When", "Actor", "Action", "Details"]}
                rows={data.audit.map((a) => [
                  String(a.created_at),
                  a.actor_id,
                  a.action,
                  formatAuditDetail(a.detail),
                ])}
              />
            </Card>
          </>
        )}
        {tab === "settings" && <SettingsPanel data={data} send={send} />}
        <DocumentsPanel data={data} refresh={() => mutate()} />
      </div>
    </ModulePageFrame>
  );
}
