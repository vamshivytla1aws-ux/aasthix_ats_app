"use client";
import React from "react";
import { UI } from "@/lib/ui";
import { apiFetchJson } from "@/lib/apiClient";
import {
  Card,
  Table,
  Form,
  displayDate,
  rupees,
  paise,
  today,
  type Data,
  type Action,
  type Field,
  type Option,
} from "./BookControls";

export function ReviewPanel({
  data,
  onClassify,
}: {
  data: Data;
  onClassify: (item: Data["reviews"][number]) => void;
}) {
  const [pendingOnly, setPendingOnly] = React.useState(true);
  return (
    <Card title="Historical classification review">
      <label className="mb-3 flex gap-2 text-sm">
        <input
          type="checkbox"
          checked={pendingOnly}
          onChange={(e) => setPendingOnly(e.target.checked)}
        />
        Show pending only
      </label>
      <Table
        headers={[
          "Source",
          "Original date",
          "Description",
          "Amount",
          "State",
          "Action",
        ]}
        rows={data.reviews
          .filter((r) => !pendingOnly || !r.voucher_id)
          .map((r) => [
            r.source_id,
            displayDate(r.original.tx_date),
            r.original.description,
            rupees(r.original.total_minor),
            r.voucher_id ? `Voucher ${r.voucher_id}` : "Needs review",
            !r.voucher_id ? (
              <button
                key={r.id}
                className="underline"
                disabled={!data.access.post}
                onClick={() => onClassify(r)}
              >
                Classify
              </button>
            ) : (
              r.resolution_note
            ),
          ])}
      />
    </Card>
  );
}
export function BillingPanel({
  data,
  send,
  bankField,
}: {
  data: Data;
  send: Action;
  bankField: Field;
}) {
  return (
    <>
      <Form
        title="Record invoice or supplier bill"
        action={send}
        enabled={data.access.post}
        base={{ action: "bill" }}
        submitLabel="Post document"
        fields={[
          {
            name: "kind",
            label: "Document type",
            type: "select",
            options: [
              { value: "invoice", label: "Customer invoice" },
              { value: "bill", label: "Supplier bill" },
            ],
          },
          { name: "counterparty", label: "Customer or supplier" },
          { name: "number", label: "Document number" },
          { name: "date", label: "Document date", type: "date" },
          { name: "dueDate", label: "Due date", type: "date" },
          { name: "netMinor", label: "Net amount (₹)", type: "amount" },
          {
            name: "taxMinor",
            label: "Verified GST amount (₹)",
            type: "amount",
            value: "0",
          },
        ]}
      />
      <Card title="Income and bills">
        <Table
          headers={[
            "Reference",
            "Party",
            "Type",
            "Due",
            "Amount",
            "Settled",
            "Outstanding",
          ]}
          rows={data.documents.map((d) => [
            d.number,
            d.counterparty,
            d.kind,
            displayDate(d.due_date),
            rupees(d.amount_minor),
            rupees(d.settled_minor),
            rupees(d.outstandingMinor),
          ])}
        />
      </Card>
      <Form
        title="Record customer or supplier advance"
        action={send}
        enabled={data.access.post}
        base={{ action: "bill_advance" }}
        fields={[
          {
            name: "kind",
            label: "Advance type",
            type: "select",
            options: [
              { value: "customer", label: "Advance received from customer" },
              { value: "supplier", label: "Advance paid to supplier" },
            ],
          },
          { name: "counterparty", label: "Counterparty name" },
          bankField,
          { name: "date", label: "Advance date", type: "date" },
          { name: "amountMinor", label: "Advance amount (₹)", type: "amount" },
          { name: "reference", label: "Payment reference" },
        ]}
      />
      <Card title="Unallocated advances">
        <Table
          headers={["Counterparty", "Type", "Date", "Amount", "Remaining"]}
          rows={data.advances.map((a) => [
            a.counterparty,
            a.kind,
            displayDate(a.voucher_date),
            rupees(a.amount_minor),
            rupees(a.remaining_minor),
          ])}
        />
      </Card>
      <Form
        title="Settle a document or record a credit note"
        action={send}
        enabled={data.access.post}
        base={{ action: "settle" }}
        submitLabel="Post settlement"
        fields={[
          {
            name: "documentId",
            label: "Document",
            type: "select",
            options: data.documents
              .filter((d) => d.outstandingMinor > 0)
              .map((d) => ({
                value: String(d.id),
                label: `${d.counterparty} · ${d.number} · ${rupees(d.outstandingMinor)}`,
              })),
          },
          { ...bankField, optional: true },
          { name: "date", label: "Settlement date", type: "date" },
          {
            name: "amountMinor",
            label: "Total amount settled including TDS (₹)",
            type: "amount",
          },
          {
            name: "advanceId",
            label: "Use existing advance (optional)",
            type: "select",
            optional: true,
            options: data.advances
              .filter((a) => Number(a.remaining_minor) > 0)
              .map((a) => ({
                value: String(a.id),
                label: `${a.counterparty} · ${a.kind} · ${rupees(a.remaining_minor)}`,
              })),
          },
          {
            name: "tdsMinor",
            label: "Verified TDS withheld (₹)",
            type: "amount",
            value: "0",
          },
          { name: "reference", label: "Payment or credit note reference" },
          {
            name: "creditNote",
            label: "Credit note adjustment",
            type: "checkbox",
          },
        ]}
      />
      <Form
        title="Correct a settlement"
        action={send}
        enabled={data.access.post}
        base={{ action: "reverse_settlement" }}
        fields={[
          {
            name: "settlementId",
            label: "Settlement to reverse",
            type: "select",
            options: data.settlements
              .filter((s) => !s.reversed_by_voucher_id)
              .map((s) => ({
                value: String(s.id),
                label: `${s.id} · ${s.counterparty} · ${s.number} · ${rupees(s.amount_minor)}`,
              })),
          },
          { name: "date", label: "Correction date", type: "date" },
          { name: "note", label: "Correction reason", type: "textarea" },
        ]}
      >
        <p className="mt-3 text-sm">
          Reversal reopens the outstanding amount. Post the corrected settlement
          afterward.
        </p>
      </Form>
      <Form
        title="Refund an unallocated advance"
        action={send}
        enabled={data.access.post}
        base={{ action: "advance_refund" }}
        fields={[
          {
            name: "advanceId",
            label: "Advance",
            type: "select",
            options: data.advances
              .filter((a) => Number(a.remaining_minor) > 0)
              .map((a) => ({
                value: String(a.id),
                label: `${a.counterparty} · ${a.kind} · ${rupees(a.remaining_minor)}`,
              })),
          },
          bankField,
          { name: "date", label: "Refund date", type: "date" },
          { name: "amountMinor", label: "Refund amount (₹)", type: "amount" },
          { name: "reference", label: "Refund reference" },
        ]}
      />
    </>
  );
}
export function JournalForm({
  data,
  send,
  accountOptions,
}: {
  data: Data;
  send: Action;
  accountOptions: Option[];
}) {
  const [rows, setRows] = React.useState([
    { accountId: "", debit: "", credit: "" },
    { accountId: "", debit: "", credit: "" },
  ]);
  return (
    <Form
      title="Journal adjustment"
      action={async (body) => {
        const lines = rows.map((row) => ({
          accountId: Number(row.accountId),
          debitMinor: row.debit ? paise(row.debit) : 0,
          creditMinor: row.credit ? paise(row.credit) : 0,
        }));
        return send({ ...body, lines });
      }}
      enabled={data.access.post}
      base={{ action: "journal" }}
      fields={[
        { name: "date", label: "Journal date", type: "date" },
        { name: "reason", label: "Adjustment reason", type: "textarea" },
      ]}
      submitLabel="Post journal"
    >
      <div className="mt-3 space-y-2">
        {rows.map((row, index) => (
          <div key={index} className="grid gap-2 sm:grid-cols-3">
            <label className={UI.label}>
              Account {index + 1}
              <select
                className={UI.select}
                value={row.accountId}
                required
                onChange={(e) =>
                  setRows((items) =>
                    items.map((item, i) =>
                      i === index
                        ? { ...item, accountId: e.target.value }
                        : item,
                    ),
                  )
                }
              >
                <option value="">Choose account</option>
                {accountOptions.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
            {(["debit", "credit"] as const).map((kind) => (
              <label className={UI.label} key={kind}>
                {kind === "debit" ? "Debit" : "Credit"} (₹)
                <input
                  className={UI.input}
                  value={row[kind]}
                  inputMode="decimal"
                  onChange={(e) =>
                    setRows((items) =>
                      items.map((item, i) =>
                        i === index
                          ? { ...item, [kind]: e.target.value }
                          : item,
                      ),
                    )
                  }
                />
              </label>
            ))}
          </div>
        ))}
      </div>
      <button
        type="button"
        className={UI.secondaryButton + " mt-2"}
        onClick={() =>
          setRows((items) => [
            ...items,
            { accountId: "", debit: "", credit: "" },
          ])
        }
      >
        Add account line
      </button>
    </Form>
  );
}
export function BankPanel({
  data,
  send,
  selectedBank,
  setSelectedBank,
  bankOptions,
}: {
  data: Data;
  send: Action;
  selectedBank: string;
  setSelectedBank: (value: string) => void;
  bankOptions: Option[];
}) {
  const [csv, setCsv] = React.useState(""),
    [filename, setFilename] = React.useState(""),
    [preview, setPreview] = React.useState<{
      validRows: number;
      errors: Array<{ row: number; message: string }>;
      duplicates: number[];
    } | null>(null);
  const [message, setMessage] = React.useState(""),
    [busy, setBusy] = React.useState(false);
  const [duplicateNote, setDuplicateNote] = React.useState("");
  const rows = data.bankRows.filter(
    (r) => String(r.account_id) === selectedBank,
  );
  const importKey = React.useRef("");
  return (
    <Card title="Bank statement reconciliation">
      <label className={UI.label}>
        Bank account
        <select
          className={UI.select}
          value={selectedBank}
          onChange={(e) => {
            setSelectedBank(e.target.value);
            setPreview(null);
            importKey.current = crypto.randomUUID();
          }}
        >
          <option value="">Choose account</option>
          {bankOptions.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      <p className="my-3 text-sm">
        CSV columns are date, description, reference, money_in, money_out. Use
        YYYY-MM-DD dates and rupee amounts.
      </p>
      <label className={UI.label}>
        Statement CSV
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={!data.access.manage || busy}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (file.size > 2_000_000) {
              setMessage("Choose a CSV up to 2 MB.");
              return;
            }
            setCsv(await file.text());
            setFilename(file.name);
            setPreview(null);
            importKey.current = crypto.randomUUID();
          }}
        />
      </label>
      <div className="mt-3 flex gap-2">
        {["bank_preview", "bank_import"].map((action) => (
          <button
            key={action}
            className={UI.secondaryButton}
            disabled={
              !data.access.manage ||
              busy ||
              !csv ||
              !selectedBank ||
              (action === "bank_import" &&
                (!preview ||
                  preview.errors.length > 0 ||
                  (preview.duplicates.length > 0 && !duplicateNote.trim())))
            }
            onClick={async () => {
              setBusy(true);
              setMessage("");
              try {
                const result = await send({
                  action,
                  accountId: Number(selectedBank),
                  filename,
                  csv,
                  idempotencyKey: importKey.current,
                  ...(action === "bank_import" && preview?.duplicates.length
                    ? {
                        confirmedDuplicateRows: preview.duplicates,
                        duplicateReviewNote: duplicateNote,
                      }
                    : {}),
                });
                if (action === "bank_preview")
                  setPreview(result as typeof preview);
                else {
                  setCsv("");
                  setPreview(null);
                  setMessage("Statement imported.");
                  setDuplicateNote("");
                }
              } catch (error) {
                setMessage(
                  error instanceof Error
                    ? error.message
                    : "Unable to import statement.",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            {action === "bank_preview"
              ? "Preview import"
              : "Import reviewed statement"}
          </button>
        ))}
      </div>
      {preview && (
        <div className="mt-3 text-sm">
          <p>
            {preview.validRows} valid rows · {preview.errors.length} rejected ·{" "}
            {preview.duplicates.length} possible duplicates
          </p>
          {preview.errors.map((e) => (
            <p key={e.row}>
              Row {e.row} · {e.message}
            </p>
          ))}
          {preview.duplicates.length > 0 && (
            <p>
              Review duplicate rows {preview.duplicates.join(", ")} before
              importing.
            </p>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="mt-3 text-sm">
          {message}
        </p>
      )}
      {preview && preview.duplicates.length > 0 && (
        <label className={UI.label + " mt-3"}>
          Explain why the flagged rows are separate bank transactions
          <textarea
            className={UI.input}
            value={duplicateNote}
            disabled={busy}
            onChange={(e) => {
              setDuplicateNote(e.target.value);
              importKey.current = crypto.randomUUID();
            }}
          />
        </label>
      )}
      <Table
        headers={[
          "Row",
          "Date",
          "Statement description",
          "Money in/(out)",
          "Matched voucher line",
        ]}
        rows={rows.map((r) => [
          r.id,
          displayDate(r.entry_date),
          r.description,
          rupees(r.signed_minor),
          r.matched_line_id || "Unmatched",
        ])}
      />
      <Form
        title="Match a statement row"
        action={send}
        enabled={data.access.manage}
        base={{ action: "bank_match" }}
        fields={[
          {
            name: "rowId",
            label: "Statement row",
            type: "select",
            options: rows
              .filter((r) => !r.matched_line_id)
              .map((r) => ({
                value: String(r.id),
                label: `${r.id} · ${r.description} · ${rupees(r.signed_minor)}`,
              })),
          },
          {
            name: "lineId",
            label: "Voucher bank line",
            type: "select",
            options: data.lines
              .filter((l) => String(l.accountId) === selectedBank)
              .map((l) => ({
                value: String(l.id),
                label: `${l.id} · ${l.narration} · ${rupees(l.debitMinor - l.creditMinor)}`,
              })),
          },
        ]}
      />
      <Form
        title="Remove an incorrect match"
        action={send}
        enabled={data.access.manage}
        base={{ action: "bank_match" }}
        fields={[
          {
            name: "rowId",
            label: "Matched statement row",
            type: "select",
            options: rows
              .filter((r) => r.matched_line_id)
              .map((r) => ({
                value: String(r.id),
                label: `${r.id} · ${r.description}`,
              })),
          },
          { name: "note", label: "Reason", type: "textarea" },
        ]}
      />
      <Form
        key={selectedBank}
        title="Record bank reconciliation"
        action={send}
        enabled={data.access.manage && !!selectedBank}
        base={{ action: "bank_reconcile", accountId: Number(selectedBank) }}
        fields={[
          { name: "date", label: "Statement through date", type: "date" },
          {
            name: "statementMinor",
            label: "Statement closing balance (₹)",
            type: "amount",
          },
        ]}
      />
      <Table
        headers={[
          "Account",
          "As of",
          "Statement balance",
          "Book balance",
          "Outstanding receipts",
          "Outstanding payments",
          "Current status",
        ]}
        rows={data.reconciliations.map((r) => [
          bankOptions.find((a) => a.value === String(r.account_id))?.label,
          displayDate(r.as_of),
          rupees(r.statement_minor),
          rupees(r.book_minor),
          rupees(r.outstanding_debit_minor),
          rupees(r.outstanding_credit_minor),
          r.needs_review
            ? "Changes since reconciliation — review again"
            : "Reconciled",
        ])}
      />
    </Card>
  );
}
export function BackupPanel({
  enabled,
  notify,
  refresh,
}: {
  enabled: boolean;
  notify: (message: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const [archive, setArchive] = React.useState<unknown>(null),
    [preview, setPreview] = React.useState<{
      checksum: string;
      tables: Array<{ table: string; count: number }>;
    } | null>(null),
    [confirmingRestore, setConfirmingRestore] = React.useState(false),
    [busy, setBusy] = React.useState(false);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "Backup operation failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Backup and restore">
      <div className="flex flex-wrap gap-3">
        <button
          className={UI.secondaryButton}
          disabled={!enabled || busy}
          onClick={() =>
            void run(async () => {
              const { backup } = await apiFetchJson<{ backup: unknown }>(
                "/api/finance/backup",
              );
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(backup, null, 2)], {
                  type: "application/json",
                }),
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = `finance-books-${today()}.json`;
              link.click();
              URL.revokeObjectURL(url);
              notify("Finance archive exported with checksum.");
            })
          }
        >
          Export complete Finance archive
        </button>
        <label className={UI.label}>
          Preview recovery archive
          <input
            disabled={!enabled || busy}
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void run(async () => {
                if (file.size > 50_000_000)
                  throw new Error("Choose an archive up to 50 MB.");
                const backup = JSON.parse(await file.text());
                setPreview(null);
                setConfirmingRestore(false);
                setArchive(backup);
                const result = await apiFetchJson<{ preview: typeof preview }>(
                  "/api/finance/restore/preview",
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ backup }),
                  },
                );
                setPreview(result.preview);
              });
            }}
          />
        </label>
      </div>
      {preview && (
        <div className="mt-4">
          <Table
            headers={["Table", "Records"]}
            rows={preview.tables.map((t) => [t.table, t.count])}
          />
          {!confirmingRestore ? (
            <button
              type="button"
              className={UI.secondaryButton + " mt-3"}
              disabled={busy || !enabled}
              onClick={() => setConfirmingRestore(true)}
            >
              Confirm Finance restore
            </button>
          ) : (
            <div
              role="alertdialog"
              aria-label="Confirm Finance restore"
              className="mt-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
            >
              <p>
                Restore this Finance archive? Current Finance records will be
                replaced and a pre-restore archive will be retained.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={UI.primaryButton + " py-1.5 text-xs"}
                  disabled={busy || !enabled}
                  onClick={() => {
                    void run(async () => {
                      await apiFetchJson("/api/finance/restore/apply", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          backup: archive,
                          confirmation: preview.checksum,
                        }),
                      });
                      setPreview(null);
                      setArchive(null);
                      setConfirmingRestore(false);
                      await refresh();
                      notify("Finance archive restored and verified.");
                    });
                  }}
                >
                  {busy ? "Restoring…" : "Yes, restore archive"}
                </button>
                <button
                  type="button"
                  className={UI.secondaryButton + " py-1.5 text-xs"}
                  disabled={busy}
                  onClick={() => setConfirmingRestore(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
export function DocumentsPanel({
  data,
  refresh,
}: {
  data: Data;
  refresh: () => Promise<unknown>;
}) {
  const [message, setMessage] = React.useState(""),
    [busy, setBusy] = React.useState(false);
  return (
    <details className={UI.card + " p-4"}>
      <summary className="cursor-pointer font-semibold">
        Supporting documents
      </summary>
      <form
        className="mt-3 grid gap-3 sm:grid-cols-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const formEl = e.currentTarget;
          setBusy(true);
          setMessage("");
          try {
            await apiFetchJson("/api/finance/books/documents", {
              method: "POST",
              body: new FormData(formEl),
            });
            formEl.reset();
            await refresh();
            setMessage("Document saved.");
          } catch (error) {
            setMessage(
              error instanceof Error ? error.message : "Unable to upload.",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className={UI.label}>
          Voucher (optional)
          <select className={UI.select} name="voucherId">
            <option value="">Choose voucher</option>
            {Array.from(
              new Map(data.lines.map((l) => [l.voucherId, l])).values(),
            ).map((l) => (
              <option key={l.voucherId} value={l.voucherId}>
                {l.voucherId} · {l.narration}
              </option>
            ))}
          </select>
        </label>
        <label className={UI.label}>
          Partner (optional)
          <select className={UI.select} name="partnerId">
            <option value="">Choose partner</option>
            {data.partners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className={UI.label}>
          PDF or image up to 5 MB
          <input
            name="file"
            type="file"
            required
            accept=".pdf,.png,.jpg,.jpeg"
            disabled={!data.access.manage || busy}
          />
        </label>
        <button
          className={UI.secondaryButton}
          disabled={!data.access.manage || busy}
        >
          Upload supporting document
        </button>
      </form>
      {message && (
        <p role="status" className="mt-3 text-sm">
          {message}
        </p>
      )}
      <Table
        headers={["Document", "Voucher", "Partner"]}
        rows={data.attachments.map((d) => [
          <a
            key={d.id}
            className="underline"
            href={`/api/finance/books/documents?id=${d.id}`}
          >
            {d.filename}
          </a>,
          d.voucher_id || "—",
          d.partner_id || "—",
        ])}
      />
    </details>
  );
}
export function SettingsPanel({ data, send }: { data: Data; send: Action }) {
  return (
    <>
      <Card title="Chart of accounts">
        <Table
          headers={["Code", "Account", "Type", "Partner", "Bank/cash"]}
          rows={data.accounts.map((a) => [
            a.code,
            a.name,
            a.account_type,
            a.partner_id || "—",
            a.is_bank ? "Yes" : "No",
          ])}
        />
      </Card>
      <Form
        title="Add account"
        action={send}
        enabled={data.access.manage}
        base={{ action: "account" }}
        fields={[
          { name: "code", label: "Unique account code" },
          { name: "name", label: "Account name" },
          {
            name: "accountType",
            label: "Account type",
            type: "select",
            options: ["asset", "liability", "equity", "income", "expense"].map(
              (value) => ({ value, label: value }),
            ),
          },
          { name: "isBank", label: "Bank or cash account", type: "checkbox" },
        ]}
      />
      <Form
        key={JSON.stringify(data.config.settings)}
        title="Finance / CA verification"
        action={send}
        enabled={data.access.owner}
        base={{ action: "settings" }}
        fields={[
          {
            name: "entityName",
            label: "Legal entity name",
            value: data.config.settings.entityName || "",
            optional: true,
          },
          {
            name: "gstin",
            label: "GSTIN",
            value: data.config.settings.gstin || "",
            optional: true,
          },
          {
            name: "gstReviewed",
            label: "GST treatment verified",
            type: "checkbox",
            value: String(Boolean(data.config.settings.gstReviewed)),
          },
          {
            name: "tdsReviewed",
            label: "TDS treatment verified",
            type: "checkbox",
            value: String(Boolean(data.config.settings.tdsReviewed)),
          },
          { name: "note", label: "Verification note", type: "textarea" },
        ]}
      >
        <p className="mt-3 text-sm">
          Tax amounts come from reviewed documents. No rates are assumed.
        </p>
      </Form>
      <Card title="Locked periods">
        <Table
          headers={["From", "To", "Reason"]}
          rows={data.locks.map((l) => [
            displayDate(l.from_date),
            displayDate(l.to_date),
            l.reason,
          ])}
        />
      </Card>
      <Form
        title="Lock accounting period"
        action={send}
        enabled={data.access.lock}
        base={{ action: "lock" }}
        fields={[
          { name: "from", label: "From", type: "date" },
          { name: "to", label: "Through", type: "date" },
          { name: "note", label: "Closing note", type: "textarea" },
        ]}
      />
      <Form
        title="Unlock accounting period"
        action={send}
        enabled={data.access.owner}
        base={{ action: "unlock" }}
        fields={[
          {
            name: "lockId",
            label: "Period",
            type: "select",
            options: data.locks.map((l) => ({
              value: String(l.id),
              label: `${l.from_date} to ${l.to_date}`,
            })),
          },
          { name: "note", label: "Reason", type: "textarea" },
        ]}
      />
    </>
  );
}
