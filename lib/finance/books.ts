import { createHash } from "node:crypto";
import { pool } from "@/lib/db";
import type { PoolClient } from "pg";
import type { AuthAccess } from "@/lib/rbac";

export class FinanceError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export type BookLine = {
  accountId: number;
  debitMinor: number;
  creditMinor: number;
};
type AccountRow = {
  id: string;
  code: string;
  name: string;
  account_type: string;
  partner_id: string | null;
  is_bank: boolean;
  active: boolean;
};
type PartnerRow = {
  id: string;
  name: string;
  email: string | null;
  role_label: string | null;
  joined_at: string | null;
  is_active: boolean;
};
type LineRow = {
  id: string;
  account_id: string;
  voucher_id: string;
  debit_minor: string;
  credit_minor: string;
  voucher_date: string;
  kind: string;
  narration: string;
  reference: string;
  reverses_id: string | null;
  reversal_kind: string | null;
  account_name: string;
  code: string;
  account_type: string;
  partner_id: string | null;
  is_bank: boolean;
};
type AgreementRow = {
  id: string;
  partner_id: string;
  from_date: string;
  to_date: string;
  commitment_minor: string;
  ownership_basis_points: number | null;
  profit_share_basis_points: number | null;
  note: string;
};
export type VoucherInput = {
  date: string;
  kind: string;
  narration: string;
  reference?: string;
  idempotencyKey: string;
  lines: BookLine[];
  reversesId?: number;
};
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
const digest = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
export function money(value: unknown, zero = false): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < (zero ? 0 : 1) ||
    value > 1_000_000_000_000
  ) {
    throw new FinanceError(
      "Enter an amount in whole paise within the supported range.",
    );
  }
  return value;
}
export function dateOnly(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value < "2000-01-01" ||
    value > "9999-12-31" ||
    !Number.isFinite(new Date(value).getTime()) ||
    new Date(value).toISOString().slice(0, 10) !== value
  ) {
    throw new FinanceError("Enter a valid date.");
  }
  return value;
}
export function currentDate() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return ["year", "month", "day"]
    .map((type) => parts.find((part) => part.type === type)!.value)
    .join("-");
}
export function periodRange(params: URLSearchParams) {
  const today = currentDate();
  const currentYear =
    Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0);
  const preset = params.get("preset") || "financial_year";
  if (preset === "full")
    return {
      from: "2000-01-01",
      to: today,
      label: "All records through today",
    };
  if (preset === "financial_year" || preset === "yearly") {
    const year = Number(params.get("year") || currentYear);
    if (!Number.isInteger(year) || year < 2000 || year > 9998)
      throw new FinanceError("Select a valid year.");
    return preset === "yearly"
      ? {
          from: `${year}-01-01`,
          to: `${year}-12-31`,
          label: `Calendar year ${year}`,
        }
      : {
          from: `${year}-04-01`,
          to: `${year + 1}-03-31`,
          label: `FY ${year}-${String(year + 1).slice(-2)}`,
        };
  }
  if (preset === "monthly") {
    const month = params.get("month") || today.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw new FinanceError("Select a valid month.");
    const [year, number] = month.split("-").map(Number);
    return {
      from: dateOnly(month + "-01"),
      to: `${month}-${new Date(Date.UTC(year, number, 0)).getUTCDate()}`,
      label: month,
    };
  }
  if (preset !== "custom")
    throw new FinanceError("Select a valid reporting range.");
  const from = dateOnly(params.get("from")),
    to = dateOnly(params.get("to"));
  if (from > to)
    throw new FinanceError("The end date must follow the start date.");
  return { from, to, label: `${from} to ${to}` };
}
export async function bookTransaction<T>(
  workspaceId: number,
  work: (db: PoolClient) => Promise<T>,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [workspaceId]);
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
export async function audit(
  db: PoolClient,
  workspace: number,
  actor: number,
  action: string,
  detail: unknown,
) {
  await db.query(
    "INSERT INTO finance_book_audit(workspace_id,actor_id,action,detail) VALUES($1,$2,$3,$4::jsonb)",
    [workspace, actor, action, JSON.stringify(detail)],
  );
}
export async function requireBooks(db: PoolClient, workspace: number) {
  const books = (
    await db.query("SELECT * FROM finance_books WHERE workspace_id=$1", [
      workspace,
    ])
  ).rows[0];
  if (!books)
    throw new FinanceError(
      "Bookkeeping has not been initialized. Complete the verified backup and initialize in Settings.",
      409,
    );
  return books;
}
export async function checkPeriod(
  db: PoolClient,
  workspace: number,
  date: string,
) {
  dateOnly(date);
  if (date > currentDate())
    throw new FinanceError(
      "Future entries must wait until their posting date.",
    );
  if (
    (
      await db.query(
        "SELECT 1 FROM finance_period_locks WHERE workspace_id=$1 AND $2::date BETWEEN from_date AND to_date",
        [workspace, date],
      )
    ).rowCount
  ) {
    throw new FinanceError("This accounting period is locked.", 409);
  }
}
export function checkVoucher(input: VoucherInput) {
  dateOnly(input.date);
  if (
    !input.narration?.trim() ||
    input.narration.length > 1000 ||
    !input.kind?.trim() ||
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.length < 8 ||
    input.idempotencyKey.length > 150
  ) {
    throw new FinanceError("Enter a narration and a valid save reference.");
  }
  if (
    !Array.isArray(input.lines) ||
    input.lines.length < 2 ||
    input.lines.length > 100
  )
    throw new FinanceError("A voucher needs 2 to 100 account lines.");
  let debit = 0,
    credit = 0;
  for (const line of input.lines) {
    money(line.accountId);
    money(line.debitMinor, true);
    money(line.creditMinor, true);
    if (line.debitMinor > 0 === line.creditMinor > 0)
      throw new FinanceError("Each line needs either a debit or a credit.");
    debit += line.debitMinor;
    credit += line.creditMinor;
  }
  if (debit !== credit || !Number.isSafeInteger(debit))
    throw new FinanceError("Voucher debits and credits must balance.");
}
export async function postVoucher(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: VoucherInput,
) {
  checkVoucher(input);
  const hash = digest(input);
  const existing = (
    await db.query(
      "SELECT id,request_hash FROM finance_vouchers WHERE workspace_id=$1 AND idempotency_key=$2",
      [workspace, input.idempotencyKey],
    )
  ).rows[0];
  if (existing) {
    if (existing.request_hash !== hash)
      throw new FinanceError(
        "This save reference was already used with different details.",
        409,
      );
    return Number(existing.id);
  }
  await requireBooks(db, workspace);
  await checkPeriod(db, workspace, input.date);
  const ids = input.lines.map((line) => line.accountId);
  const accounts = await db.query(
    "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND active=true AND id=ANY($2::bigint[])",
    [workspace, ids],
  );
  if (accounts.rowCount !== new Set(ids).size)
    throw new FinanceError("Select active accounts from this workspace.");
  const voucher = (
    await db.query(
      `INSERT INTO finance_vouchers(workspace_id,voucher_date,kind,narration,reference,idempotency_key,request_hash,actor_id,reverses_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [
        workspace,
        input.date,
        input.kind,
        input.narration.trim(),
        input.reference || "",
        input.idempotencyKey,
        hash,
        actor,
        input.reversesId || null,
      ],
    )
  ).rows[0];
  for (const line of input.lines)
    await db.query(
      "INSERT INTO finance_voucher_lines(workspace_id,voucher_id,account_id,debit_minor,credit_minor) VALUES($1,$2,$3,$4,$5)",
      [
        workspace,
        voucher.id,
        line.accountId,
        line.debitMinor,
        line.creditMinor,
      ],
    );
  await audit(db, workspace, actor, "voucher.posted", {
    id: voucher.id,
    kind: input.kind,
    reversesId: input.reversesId,
  });
  return Number(voucher.id);
}
const defaultAccounts = [
  ["BANK", "Company bank", "asset", true],
  ["CASH", "Cash", "asset", true],
  ["AR", "Customer receivables", "asset", false],
  ["AP", "Supplier payables", "liability", false],
  ["REVENUE", "Service income", "income", false],
  ["EXPENSE", "Operating expenses", "expense", false],
  ["ASSET", "Equipment and other assets", "asset", false],
  ["OPENING", "Opening balance equity", "equity", false],
  ["GST_IN", "GST input", "asset", false],
  ["GST_OUT", "GST output", "liability", false],
  ["TDS_IN", "TDS receivable", "asset", false],
  ["TDS_OUT", "TDS payable", "liability", false],
  ["CUSTOMER_ADV", "Customer advances", "liability", false],
  ["SUPPLIER_ADV", "Supplier advances", "asset", false],
] as const;
export async function ensurePartnerAccounts(
  db: PoolClient,
  workspace: number,
  partner: number,
) {
  const record = (
    await db.query(
      "SELECT name FROM finance_partners WHERE workspace_id=$1 AND id=$2",
      [workspace, partner],
    )
  ).rows[0];
  if (!record) throw new FinanceError("Partner not found.");
  for (const [code, name, type] of [
    ["CAPITAL", "Capital", "equity"],
    ["LOAN", "Loan", "liability"],
    ["DUE", "Reimbursements due", "liability"],
    ["ADVANCE", "Advances", "asset"],
  ]) {
    await db.query(
      "INSERT INTO finance_book_accounts(workspace_id,code,name,account_type,partner_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,code) DO NOTHING",
      [
        workspace,
        `${code}_${partner}`,
        `${record.name} · ${name}`,
        type,
        partner,
      ],
    );
  }
}
export async function initializeBooks(
  workspace: number,
  actor: number,
  backupReference: string,
) {
  if (!backupReference?.trim())
    throw new FinanceError("Record the verified backup reference.");
  return bookTransaction(workspace, async (db) => {
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    const inserted = await db.query(
      "INSERT INTO finance_books(workspace_id,settings) VALUES($1,$2::jsonb) ON CONFLICT DO NOTHING RETURNING workspace_id",
      [workspace, JSON.stringify({ backupReference })],
    );
    if (!inserted.rowCount) return { initialized: true };
    for (const [code, name, type, bank] of defaultAccounts)
      await db.query(
        "INSERT INTO finance_book_accounts(workspace_id,code,name,account_type,is_bank) VALUES($1,$2,$3,$4,$5)",
        [workspace, code, name, type, bank],
      );
    for (const table of [
      "finance_workspaces",
      "finance_partners",
      "finance_transactions",
      "finance_import_batches",
      "finance_user_preferences",
    ]) {
      const where = table === "finance_workspaces" ? "id" : "workspace_id";
      await db.query(
        `INSERT INTO finance_source_archive(workspace_id,source_table,source_id,original)
        SELECT $1,$2,id,to_jsonb(t) FROM ${table} t WHERE ${where}=$1`,
        [workspace, table],
      );
    }
    const partners = (
      await db.query("SELECT id FROM finance_partners WHERE workspace_id=$1", [
        workspace,
      ])
    ).rows;
    for (const partner of partners)
      await ensurePartnerAccounts(db, workspace, Number(partner.id));
    await db.query(
      `INSERT INTO finance_migration_reviews(workspace_id,source_id,reason,source_hash)
      SELECT $1,source_id,'Verify classification, original date and linked entries before posting.',md5(original::text)
      FROM finance_source_archive WHERE workspace_id=$1 AND source_table='finance_transactions'`,
      [workspace],
    );
    await audit(db, workspace, actor, "books.initialized", { backupReference });
    return { initialized: true };
  });
}
async function account(db: PoolClient, workspace: number, code: string) {
  const row = (
    await db.query(
      "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND code=$2 AND active=true",
      [workspace, code],
    )
  ).rows[0];
  if (!row) throw new FinanceError("Account is unavailable.");
  return Number(row.id);
}
export type EntryInput = {
  template: string;
  amountMinor: number;
  partnerId?: number;
  bankAccountId?: number;
  destinationAccountId?: number;
  categoryAccountId?: number;
  date: string;
  narration: string;
  reference?: string;
  idempotencyKey: string;
  reviewId?: number;
  resolutionNote?: string;
  independentSource?: boolean;
};
async function resolveSource(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: EntryInput,
  voucherId: number,
) {
  if (!input.reviewId) return;
  if (!input.resolutionNote?.trim())
    throw new FinanceError("Explain the historical classification.");
  const selected = (
    await db.query(
      `SELECT r.*,s.original FROM finance_migration_reviews r JOIN finance_source_archive s
    ON s.workspace_id=r.workspace_id AND s.source_id=r.source_id AND s.source_table='finance_transactions'
    WHERE r.workspace_id=$1 AND r.id=$2 FOR UPDATE OF r`,
      [workspace, input.reviewId],
    )
  ).rows[0];
  if (!selected) throw new FinanceError("Review item not found.");
  if (selected.voucher_id && Number(selected.voucher_id) !== voucherId)
    throw new FinanceError("This source has already been classified.", 409);
  if (Number(selected.original.total_minor) !== input.amountMinor)
    throw new FinanceError(
      "Historical classification must preserve the source amount.",
    );
  const raw = selected.original;
  if (raw.currency !== "INR")
    throw new FinanceError(
      "Review the currency conversion before classifying this source.",
    );
  const root = raw.metadata_json?.linkedSourceTxId || raw.tx_id;
  const linked = input.independentSource
    ? [selected]
    : (
        await db.query(
          `SELECT r.id,r.voucher_id,s.original FROM finance_migration_reviews r JOIN finance_source_archive s
    ON s.workspace_id=r.workspace_id AND s.source_id=r.source_id AND s.source_table='finance_transactions'
    WHERE r.workspace_id=$1 AND (s.original->>'tx_id'=$2 OR s.original->'metadata_json'->>'linkedSourceTxId'=$2) FOR UPDATE OF r`,
          [workspace, root],
        )
      ).rows;
  if (
    linked.length > 2 ||
    linked.some(
      (row) =>
        Number(row.original.total_minor) !== input.amountMinor ||
        row.original.tx_date !== raw.tx_date ||
        row.original.currency !== raw.currency ||
        (row.voucher_id && Number(row.voucher_id) !== voucherId),
    )
  ) {
    throw new FinanceError(
      "Linked source entries conflict. Review the source group before classifying.",
    );
  }
  if (linked.length === 2) {
    const investment = linked.filter(
      (row) => row.original.kind === "partner_investment",
    );
    const receipt = linked.filter(
      (row) =>
        ["company_account_entry", "direct_others_account_entry"].includes(
          row.original.kind,
        ) && row.original.account_entry_type === "credit",
    );
    if (investment.length !== 1 || receipt.length !== 1)
      throw new FinanceError(
        "This source group cannot be treated as one investment receipt.",
      );
  }
  await db.query(
    `UPDATE finance_migration_reviews SET voucher_id=$1,resolved_by=$2,resolution_note=$3 WHERE workspace_id=$4 AND id=ANY($5::bigint[])`,
    [
      voucherId,
      actor,
      input.resolutionNote,
      workspace,
      linked.map((row) => row.id),
    ],
  );
  await audit(db, workspace, actor, "source.classified", {
    reviewId: input.reviewId,
    voucherId,
    sourceDate: raw.tx_date,
    approvedDate: input.date,
    note: input.resolutionNote,
    independent: Boolean(input.independentSource),
  });
}
export async function postEntry(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: EntryInput,
) {
  const amount = money(input.amountMinor);
  let debit: number, credit: number;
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
    ].includes(input.template)
  ) {
    await ensurePartnerAccounts(db, workspace, money(input.partnerId));
  }
  const bank = async (id: unknown) => {
    const record = (
      await db.query(
        "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND is_bank=true AND active=true",
        [workspace, money(id)],
      )
    ).rows[0];
    if (!record) throw new FinanceError("Choose a bank or cash account.");
    return Number(record.id);
  };
  const cost = async () => {
    const record = (
      await db.query(
        "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND account_type IN ('asset','expense') AND is_bank=false AND partner_id IS NULL AND active=true",
        [workspace, money(input.categoryAccountId)],
      )
    ).rows[0];
    if (!record) throw new FinanceError("Choose an expense or asset account.");
    return Number(record.id);
  };
  switch (input.template) {
    case "capital":
      debit = await bank(input.bankAccountId);
      credit = await account(db, workspace, `CAPITAL_${input.partnerId}`);
      break;
    case "loan":
      debit = await bank(input.bankAccountId);
      credit = await account(db, workspace, `LOAN_${input.partnerId}`);
      break;
    case "withdrawal":
      debit = await account(db, workspace, `CAPITAL_${input.partnerId}`);
      credit = await bank(input.bankAccountId);
      break;
    case "repayment":
      debit = await account(db, workspace, `LOAN_${input.partnerId}`);
      credit = await bank(input.bankAccountId);
      break;
    case "partner_expense":
      debit = await cost();
      credit = await account(db, workspace, `DUE_${input.partnerId}`);
      break;
    case "capital_expense":
      debit = await cost();
      credit = await account(db, workspace, `CAPITAL_${input.partnerId}`);
      break;
    case "advance":
      debit = await account(db, workspace, `ADVANCE_${input.partnerId}`);
      credit = await bank(input.bankAccountId);
      break;
    case "advance_expense":
      debit = await cost();
      credit = await account(db, workspace, `ADVANCE_${input.partnerId}`);
      break;
    case "reimbursement":
      debit = await account(db, workspace, `DUE_${input.partnerId}`);
      credit = await bank(input.bankAccountId);
      break;
    case "expense":
      debit = await cost();
      credit = await bank(input.bankAccountId);
      break;
    case "income":
      debit = await bank(input.bankAccountId);
      credit = await account(db, workspace, "REVENUE");
      break;
    case "transfer":
      debit = await bank(input.destinationAccountId);
      credit = await bank(input.bankAccountId);
      if (debit === credit)
        throw new FinanceError("Choose two different accounts.");
      break;
    case "opening": {
      const target = (
        await db.query(
          "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND account_type='asset' AND active=true",
          [workspace, money(input.destinationAccountId)],
        )
      ).rows[0];
      if (!target)
        throw new FinanceError(
          "Choose an asset account for this opening balance.",
        );
      debit = Number(target.id);
      credit = await account(db, workspace, "OPENING");
      break;
    }
    default:
      throw new FinanceError("Choose a valid entry template.");
  }
  if (
    ["withdrawal", "repayment", "reimbursement", "advance_expense"].includes(
      input.template,
    )
  ) {
    const partnerAccount =
      input.template === "advance_expense" ? credit : debit;
    const balanceRows = (
      await db.query(
        `SELECT v.voucher_date::text AS dt,
                COALESCE(sum(l.credit_minor-l.debit_minor),0)::text AS delta
         FROM finance_voucher_lines l JOIN finance_vouchers v ON v.id=l.voucher_id
         WHERE l.workspace_id=$1 AND l.account_id=$2 AND v.idempotency_key<>$3
         GROUP BY v.voucher_date
         ORDER BY v.voucher_date ASC`,
        [workspace, partnerAccount, input.idempotencyKey],
      )
    ).rows as Array<{ dt: string; delta: string }>;
    const sign = input.template === "advance_expense" ? -1 : 1;
    let runningBefore = 0;
    let minFromPostingDate = Number.POSITIVE_INFINITY;
    let insertedPosting = false;
    for (const row of balanceRows) {
      if (!insertedPosting && row.dt > input.date) {
        minFromPostingDate = Math.min(minFromPostingDate, runningBefore);
        insertedPosting = true;
      }
      runningBefore += sign * Number(row.delta);
      if (row.dt >= input.date) {
        minFromPostingDate = Math.min(minFromPostingDate, runningBefore);
        if (row.dt === input.date) insertedPosting = true;
      }
    }
    if (!insertedPosting) {
      minFromPostingDate = Math.min(minFromPostingDate, runningBefore);
    }
    const available =
      minFromPostingDate === Number.POSITIVE_INFINITY ? 0 : minFromPostingDate;
    if (amount > available) {
      throw new FinanceError(
        "This amount exceeds the available partner account balance on the posting date or drives a later date negative.",
      );
    }
  }
  const voucherId = await postVoucher(db, workspace, actor, {
    date: input.date,
    kind: input.template,
    narration: input.narration,
    reference: input.reference,
    idempotencyKey: input.idempotencyKey,
    lines: [
      { accountId: debit, debitMinor: amount, creditMinor: 0 },
      { accountId: credit, debitMinor: 0, creditMinor: amount },
    ],
  });
  await resolveSource(db, workspace, actor, input, voucherId);
  return { voucherId };
}
export async function reverseVoucher(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: { id: number; date: string; note: string; idempotencyKey: string },
  allowBilling = false,
) {
  const original = (
    await db.query(
      "SELECT *,voucher_date::text FROM finance_vouchers WHERE workspace_id=$1 AND id=$2",
      [workspace, input.id],
    )
  ).rows[0];
  if (!original) throw new FinanceError("Voucher not found.");
  if (original.reverses_id)
    throw new FinanceError("Create a correcting voucher after a reversal.");
  if (dateOnly(input.date) < original.voucher_date)
    throw new FinanceError("A reversal cannot precede its original voucher.");
  if (!input.note?.trim()) throw new FinanceError("Record a reversal reason.");
  const billing = (
    await db.query(
      "SELECT 1 FROM finance_billing_documents WHERE voucher_id=$1 UNION ALL SELECT 1 FROM finance_settlements WHERE voucher_id=$1 UNION ALL SELECT 1 FROM finance_bill_advances WHERE voucher_id=$1 UNION ALL SELECT 1 FROM finance_advance_refunds WHERE voucher_id=$1",
      [input.id],
    )
  ).rowCount;
  if (billing && !allowBilling)
    throw new FinanceError(
      "Use Income & Bills to correct a billed document, settlement or advance.",
    );
  const lines = (
    await db.query(
      "SELECT account_id,debit_minor,credit_minor FROM finance_voucher_lines WHERE voucher_id=$1",
      [input.id],
    )
  ).rows;
  return {
    voucherId: await postVoucher(db, workspace, actor, {
      date: input.date,
      kind: "reversal",
      narration: input.note,
      idempotencyKey: input.idempotencyKey,
      reversesId: input.id,
      lines: lines.map((line) => ({
        accountId: Number(line.account_id),
        debitMinor: Number(line.credit_minor),
        creditMinor: Number(line.debit_minor),
      })),
    }),
  };
}
export async function reverseSettlement(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: {
    settlementId: number;
    date: string;
    note: string;
    idempotencyKey: string;
  },
) {
  const settlement = (
    await db.query(
      "SELECT * FROM finance_settlements WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [workspace, input.settlementId],
    )
  ).rows[0];
  if (!settlement || settlement.reversed_by_voucher_id)
    throw new FinanceError("Choose an active settlement.", 409);
  await requireSettlementChronology(
    db,
    Number(settlement.document_id),
    input.date,
  );
  const allocation = (
    await db.query(
      "SELECT advance_id FROM finance_advance_allocations WHERE voucher_id=$1",
      [settlement.voucher_id],
    )
  ).rows[0];
  if (allocation)
    await requireAdvanceChronology(
      db,
      Number(allocation.advance_id),
      input.date,
    );
  const result = await reverseVoucher(
    db,
    workspace,
    actor,
    { ...input, id: Number(settlement.voucher_id) },
    true,
  );
  await db.query(
    "UPDATE finance_settlements SET reversed_by_voucher_id=$1 WHERE id=$2",
    [result.voucherId, settlement.id],
  );
  await audit(db, workspace, actor, "settlement.reversed", {
    settlementId: input.settlementId,
    voucherId: result.voucherId,
    note: input.note,
  });
  return result;
}
async function requireSettlementChronology(
  db: PoolClient,
  documentId: number,
  date: string,
) {
  const later = (
    await db.query(
      `SELECT 1 FROM finance_settlements s JOIN finance_vouchers v ON v.id=s.voucher_id
    LEFT JOIN finance_vouchers r ON r.id=s.reversed_by_voucher_id
    WHERE s.document_id=$1 AND (v.voucher_date>$2::date OR r.voucher_date>$2::date) LIMIT 1`,
      [documentId, dateOnly(date)],
    )
  ).rows[0];
  if (later)
    throw new FinanceError(
      "Use a date on or after the latest settlement or correction for this document.",
    );
}
async function requireAdvanceChronology(
  db: PoolClient,
  advanceId: number,
  date: string,
) {
  const later = (
    await db.query(
      `SELECT 1 FROM finance_vouchers v WHERE v.voucher_date>$2::date AND (
    v.id IN (SELECT voucher_id FROM finance_advance_allocations WHERE advance_id=$1)
    OR v.id IN (SELECT s.reversed_by_voucher_id FROM finance_settlements s JOIN finance_advance_allocations a ON a.voucher_id=s.voucher_id WHERE a.advance_id=$1)
    OR v.id IN (SELECT voucher_id FROM finance_advance_refunds WHERE advance_id=$1)) LIMIT 1`,
      [advanceId, dateOnly(date)],
    )
  ).rows[0];
  if (later)
    throw new FinanceError(
      "Use a date on or after the latest allocation, refund or correction for this advance.",
    );
}
export async function createBill(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: {
    kind: "invoice" | "bill";
    counterparty: string;
    number: string;
    date: string;
    dueDate: string;
    netMinor: number;
    taxMinor: number;
    idempotencyKey: string;
  },
) {
  const settings = (await requireBooks(db, workspace)).settings;
  const net = money(input.netMinor),
    tax = money(input.taxMinor, true);
  if (tax && !settings.gstReviewed)
    throw new FinanceError(
      "Finance must verify GST configuration before tax can be recorded.",
    );
  if (
    !["invoice", "bill"].includes(input.kind) ||
    !input.counterparty?.trim() ||
    !input.number?.trim()
  )
    throw new FinanceError(
      "Enter document type, counterparty and reference number.",
    );
  dateOnly(input.dueDate);
  if (input.dueDate < input.date)
    throw new FinanceError("Due date cannot precede document date.");
  const invoice = input.kind === "invoice";
  const control = await account(db, workspace, invoice ? "AR" : "AP");
  const contra = await account(db, workspace, invoice ? "REVENUE" : "EXPENSE");
  const lines: BookLine[] = invoice
    ? [
        { accountId: control, debitMinor: net + tax, creditMinor: 0 },
        { accountId: contra, debitMinor: 0, creditMinor: net },
      ]
    : [
        { accountId: control, debitMinor: 0, creditMinor: net + tax },
        { accountId: contra, debitMinor: net, creditMinor: 0 },
      ];
  if (tax)
    lines.push({
      accountId: await account(db, workspace, invoice ? "GST_OUT" : "GST_IN"),
      debitMinor: invoice ? 0 : tax,
      creditMinor: invoice ? tax : 0,
    });
  const voucherId = await postVoucher(db, workspace, actor, {
    date: input.date,
    kind: input.kind,
    narration: `${input.counterparty} · ${input.number}`,
    reference: input.number,
    idempotencyKey: input.idempotencyKey,
    lines,
  });
  const existing = (
    await db.query(
      "SELECT id FROM finance_billing_documents WHERE voucher_id=$1",
      [voucherId],
    )
  ).rows[0];
  if (existing) return { documentId: Number(existing.id), voucherId };
  const document = (
    await db.query(
      `INSERT INTO finance_billing_documents(workspace_id,kind,counterparty,number,due_date,amount_minor,net_minor,tax_minor,voucher_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [
        workspace,
        input.kind,
        input.counterparty.trim(),
        input.number.trim(),
        input.dueDate,
        net + tax,
        net,
        tax,
        voucherId,
      ],
    )
  ).rows[0];
  return { documentId: Number(document.id), voucherId };
}
export async function settleBill(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: {
    documentId: number;
    amountMinor: number;
    tdsMinor: number;
    bankAccountId: number;
    date: string;
    idempotencyKey: string;
    creditNote?: boolean;
    reference?: string;
    advanceId?: number;
  },
) {
  const doc = (
    await db.query(
      "SELECT d.*,v.voucher_date::text FROM finance_billing_documents d JOIN finance_vouchers v ON v.id=d.voucher_id WHERE d.workspace_id=$1 AND d.id=$2 FOR UPDATE OF d",
      [workspace, input.documentId],
    )
  ).rows[0];
  if (!doc) throw new FinanceError("Document not found.");
  if (dateOnly(input.date) < doc.voucher_date)
    throw new FinanceError("A settlement cannot precede its document.");
  await requireSettlementChronology(db, Number(doc.id), input.date);
  const amount = money(input.amountMinor),
    tds = money(input.tdsMinor, true);
  const prior = (
    await db.query(
      "SELECT v.id,s.document_id FROM finance_vouchers v JOIN finance_settlements s ON s.voucher_id=v.id WHERE v.workspace_id=$1 AND v.idempotency_key=$2",
      [workspace, input.idempotencyKey],
    )
  ).rows[0];
  const paid = Number(
    (
      await db.query(
        "SELECT COALESCE(sum(amount_minor),0)::text AS amount FROM finance_settlements WHERE document_id=$1 AND reversed_by_voucher_id IS NULL AND ($2::bigint IS NULL OR voucher_id<>$2)",
        [doc.id, prior?.id ?? null],
      )
    ).rows[0].amount,
  );
  if (amount > Number(doc.amount_minor) - paid)
    throw new FinanceError(
      "This amount exceeds the document's outstanding balance.",
    );
  if (tds > amount || (tds && input.creditNote))
    throw new FinanceError("Check the TDS amount.");
  const settings = (await requireBooks(db, workspace)).settings;
  if (tds && !settings.tdsReviewed)
    throw new FinanceError("Finance must verify TDS treatment first.");
  const invoice = doc.kind === "invoice";
  const lines: BookLine[] = [];
  const control = await account(db, workspace, invoice ? "AR" : "AP");
  lines.push({
    accountId: control,
    debitMinor: invoice ? 0 : amount,
    creditMinor: invoice ? amount : 0,
  });
  if (input.advanceId) {
    if (input.creditNote || tds)
      throw new FinanceError(
        "Advance allocations cannot include a credit note or TDS.",
      );
    const advance = (
      await db.query(
        "SELECT a.*,v.voucher_date::text FROM finance_bill_advances a JOIN finance_vouchers v ON v.id=a.voucher_id WHERE a.workspace_id=$1 AND a.id=$2 FOR UPDATE OF a",
        [workspace, input.advanceId],
      )
    ).rows[0];
    if (
      !advance ||
      advance.counterparty.trim().toLowerCase() !==
        doc.counterparty.trim().toLowerCase() ||
      advance.kind !== (invoice ? "customer" : "supplier")
    )
      throw new FinanceError(
        "Select an advance for this counterparty and document type.",
      );
    if (input.date < advance.voucher_date)
      throw new FinanceError("An allocation cannot precede its advance.");
    await requireAdvanceChronology(db, Number(advance.id), input.date);
    const allocated = Number(
      (
        await db.query(
          `SELECT (COALESCE((SELECT sum(a.amount_minor) FROM finance_advance_allocations a JOIN finance_settlements s ON s.voucher_id=a.voucher_id WHERE a.advance_id=$1 AND s.reversed_by_voucher_id IS NULL AND ($2::bigint IS NULL OR a.voucher_id<>$2)),0)
            +COALESCE((SELECT sum(r.amount_minor) FROM finance_advance_refunds r WHERE r.advance_id=$1),0))::text AS total`,
          [advance.id, prior?.id ?? null],
        )
      ).rows[0].total,
    );
    if (amount > Number(advance.amount_minor) - allocated)
      throw new FinanceError("This amount exceeds the remaining advance.");
    lines.push({
      accountId: await account(
        db,
        workspace,
        invoice ? "CUSTOMER_ADV" : "SUPPLIER_ADV",
      ),
      debitMinor: invoice ? amount : 0,
      creditMinor: invoice ? 0 : amount,
    });
  } else if (input.creditNote) {
    const priorCredits = Number(
      (
        await db.query(
          "SELECT COALESCE(sum(amount_minor),0)::text AS total FROM finance_settlements WHERE document_id=$1 AND reversed_by_voucher_id IS NULL AND is_credit_note=true AND ($2::bigint IS NULL OR voucher_id<>$2)",
          [doc.id, prior?.id ?? null],
        )
      ).rows[0].total,
    );
    const prorateHalfUp = (num: bigint, mul: bigint, den: bigint): bigint => {
      if (den <= 0n) return 0n;
      return (num * mul + den / 2n) / den;
    };
    const docTax = BigInt(Math.round(Number(doc.tax_minor)));
    const docAmt = BigInt(Math.round(Number(doc.amount_minor)));
    const priorBig = BigInt(Math.round(priorCredits));
    const amtBig = BigInt(Math.round(amount));
    const taxBig =
      prorateHalfUp(priorBig + amtBig, docTax, docAmt) -
      prorateHalfUp(priorBig, docTax, docAmt);
    const tax = Number(taxBig);
    lines.push({
      accountId: await account(db, workspace, invoice ? "REVENUE" : "EXPENSE"),
      debitMinor: invoice ? amount - tax : 0,
      creditMinor: invoice ? 0 : amount - tax,
    });
    if (tax)
      lines.push({
        accountId: await account(db, workspace, invoice ? "GST_OUT" : "GST_IN"),
        debitMinor: invoice ? tax : 0,
        creditMinor: invoice ? 0 : tax,
      });
  } else {
    const bank = (
      await db.query(
        "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND is_bank=true AND active=true",
        [workspace, input.bankAccountId],
      )
    ).rows[0];
    if (!bank) throw new FinanceError("Choose a cash or bank account.");
    if (amount > tds)
      lines.push({
        accountId: Number(bank.id),
        debitMinor: invoice ? amount - tds : 0,
        creditMinor: invoice ? 0 : amount - tds,
      });
    if (tds)
      lines.push({
        accountId: await account(db, workspace, invoice ? "TDS_IN" : "TDS_OUT"),
        debitMinor: invoice ? tds : 0,
        creditMinor: invoice ? 0 : tds,
      });
  }
  const voucherId = await postVoucher(db, workspace, actor, {
    date: input.date,
    kind: input.creditNote ? "credit_note" : "settlement",
    narration: `${doc.counterparty} · ${doc.number}`,
    reference: input.reference,
    idempotencyKey: input.idempotencyKey,
    lines,
  });
  await db.query(
    "INSERT INTO finance_settlements(workspace_id,document_id,voucher_id,amount_minor,tds_minor,is_credit_note) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(voucher_id) DO NOTHING",
    [workspace, doc.id, voucherId, amount, tds, Boolean(input.creditNote)],
  );
  if (input.advanceId)
    await db.query(
      "INSERT INTO finance_advance_allocations(workspace_id,advance_id,document_id,voucher_id,amount_minor) VALUES($1,$2,$3,$4,$5) ON CONFLICT(voucher_id) DO NOTHING",
      [workspace, input.advanceId, doc.id, voucherId, amount],
    );
  return { voucherId };
}
export async function recordBillAdvance(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: {
    kind: "customer" | "supplier";
    counterparty: string;
    amountMinor: number;
    bankAccountId: number;
    date: string;
    reference: string;
    idempotencyKey: string;
  },
) {
  if (
    !["customer", "supplier"].includes(input.kind) ||
    !input.counterparty?.trim()
  )
    throw new FinanceError("Enter the advance type and counterparty.");
  const amount = money(input.amountMinor);
  const bank = (
    await db.query(
      "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND is_bank=true AND active=true",
      [workspace, input.bankAccountId],
    )
  ).rows[0];
  if (!bank) throw new FinanceError("Choose a cash or bank account.");
  const other = await account(
    db,
    workspace,
    input.kind === "customer" ? "CUSTOMER_ADV" : "SUPPLIER_ADV",
  );
  const debit = input.kind === "customer" ? Number(bank.id) : other,
    credit = input.kind === "customer" ? other : Number(bank.id);
  const voucherId = await postVoucher(db, workspace, actor, {
    date: input.date,
    kind: "bill_advance",
    narration: input.counterparty,
    reference: input.reference,
    idempotencyKey: input.idempotencyKey,
    lines: [
      { accountId: debit, debitMinor: amount, creditMinor: 0 },
      { accountId: credit, debitMinor: 0, creditMinor: amount },
    ],
  });
  const row = (
    await db.query(
      "INSERT INTO finance_bill_advances(workspace_id,counterparty,kind,amount_minor,voucher_id) VALUES($1,$2,$3,$4,$5) RETURNING id",
      [workspace, input.counterparty.trim(), input.kind, amount, voucherId],
    )
  ).rows[0];
  return { advanceId: Number(row.id), voucherId };
}
export async function refundBillAdvance(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: {
    advanceId: number;
    amountMinor: number;
    bankAccountId: number;
    date: string;
    reference: string;
    idempotencyKey: string;
  },
) {
  const advance = (
    await db.query(
      "SELECT a.*,v.voucher_date::text FROM finance_bill_advances a JOIN finance_vouchers v ON v.id=a.voucher_id WHERE a.workspace_id=$1 AND a.id=$2 FOR UPDATE OF a",
      [workspace, input.advanceId],
    )
  ).rows[0];
  if (!advance) throw new FinanceError("Advance not found.");
  if (dateOnly(input.date) < advance.voucher_date)
    throw new FinanceError("A refund cannot precede its advance.");
  await requireAdvanceChronology(db, Number(advance.id), input.date);
  const used = Number(
    (
      await db.query(
        `SELECT (COALESCE((SELECT sum(a.amount_minor) FROM finance_advance_allocations a JOIN finance_settlements s ON s.voucher_id=a.voucher_id
    WHERE a.advance_id=$1 AND s.reversed_by_voucher_id IS NULL),0)+COALESCE((SELECT sum(r.amount_minor) FROM finance_advance_refunds r WHERE r.advance_id=$1),0))::text AS total`,
        [advance.id],
      )
    ).rows[0].total,
  );
  const amount = money(input.amountMinor);
  if (amount > Number(advance.amount_minor) - used)
    throw new FinanceError("Refund exceeds the remaining advance.");
  const bank = (
    await db.query(
      "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND active=true AND is_bank=true",
      [workspace, input.bankAccountId],
    )
  ).rows[0];
  if (!bank) throw new FinanceError("Select a bank or cash account.");
  const control = await account(
    db,
    workspace,
    advance.kind === "customer" ? "CUSTOMER_ADV" : "SUPPLIER_ADV",
  );
  const debit = advance.kind === "customer" ? control : Number(bank.id),
    credit = advance.kind === "customer" ? Number(bank.id) : control;
  const voucherId = await postVoucher(db, workspace, actor, {
    date: input.date,
    kind: "advance_refund",
    narration: `Refund · ${advance.counterparty}`,
    reference: input.reference,
    idempotencyKey: input.idempotencyKey,
    lines: [
      { accountId: debit, debitMinor: amount, creditMinor: 0 },
      { accountId: credit, debitMinor: 0, creditMinor: amount },
    ],
  });
  await db.query(
    "INSERT INTO finance_advance_refunds(workspace_id,advance_id,voucher_id,amount_minor) VALUES($1,$2,$3,$4)",
    [workspace, advance.id, voucherId, amount],
  );
  return { voucherId };
}
export async function readBooks(workspace: number, params: URLSearchParams) {
  const range = periodRange(params);
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const config = (
      await db.query("SELECT * FROM finance_books WHERE workspace_id=$1", [
        workspace,
      ])
    ).rows[0];
    if (!config) {
      await db.query("COMMIT");
      return { initialized: false, range };
    }
    const accounts = (
      await db.query<AccountRow>(
        "SELECT * FROM finance_book_accounts WHERE workspace_id=$1 ORDER BY code",
        [workspace],
      )
    ).rows;
    const partners = (
      await db.query<PartnerRow>(
        "SELECT *,joined_at::text FROM finance_partners WHERE workspace_id=$1 ORDER BY lower(name)",
        [workspace],
      )
    ).rows;
    const lines = (
      await db.query<LineRow>(
        `SELECT l.id,l.account_id,l.voucher_id,l.debit_minor::text,l.credit_minor::text,v.voucher_date::text,v.kind,v.narration,v.reference,v.reverses_id,ov.kind AS reversal_kind,
      a.name AS account_name,a.code,a.account_type,a.partner_id,a.is_bank
      FROM finance_voucher_lines l JOIN finance_vouchers v ON v.id=l.voucher_id JOIN finance_book_accounts a ON a.id=l.account_id LEFT JOIN finance_vouchers ov ON ov.id=v.reverses_id
      WHERE l.workspace_id=$1 AND v.voucher_date<=$2 ORDER BY v.voucher_date,v.id,l.id`,
        [workspace, range.to],
      )
    ).rows;
    const movements = lines.map((row) => ({
      ...row,
      debitMinor: Number(row.debit_minor),
      creditMinor: Number(row.credit_minor),
      accountId: Number(row.account_id),
      voucherId: Number(row.voucher_id),
    }));
    const balances = accounts.map((a) => {
      const selected = movements.filter((l) => l.accountId === Number(a.id));
      const opening = selected
        .filter((l) => l.voucher_date < range.from)
        .reduce((sum, l) => sum + l.debitMinor - l.creditMinor, 0);
      const period = selected.filter((l) => l.voucher_date >= range.from);
      const debit = period.reduce((sum, l) => sum + l.debitMinor, 0),
        credit = period.reduce((sum, l) => sum + l.creditMinor, 0);
      return {
        ...a,
        id: Number(a.id),
        openingMinor: opening,
        debitMinor: debit,
        creditMinor: credit,
        closingMinor: opening + debit - credit,
      };
    });
    if (
      balances.some(
        (a) =>
          ![a.openingMinor, a.debitMinor, a.creditMinor, a.closingMinor].every(
            Number.isSafeInteger,
          ),
      )
    ) {
      throw new FinanceError(
        "These balances exceed the supported reporting range.",
      );
    }
    const agreements = (
      await db.query<AgreementRow>(
        "SELECT a.*,a.from_date::text,a.to_date::text FROM finance_partner_agreements a WHERE workspace_id=$1 ORDER BY a.from_date,a.id",
        [workspace],
      )
    ).rows;
    const partnerStatements = partners.map((partner) => {
      const selected = movements.filter(
        (l) => Number(l.partner_id) === Number(partner.id),
      );
      const opening = selected
        .filter((l) => l.voucher_date < range.from)
        .reduce((sum, l) => sum + l.creditMinor - l.debitMinor, 0);
      let running = opening;
      const rows = selected
        .filter((l) => l.voucher_date >= range.from)
        .map((l) => ({
          ...l,
          runningMinor: (running += l.creditMinor - l.debitMinor),
        }));
      const annual = new Map<
        string,
        {
          year: string;
          capitalMinor: number;
          loansMinor: number;
          personallyPaidMinor: number;
          returnsMinor: number;
        }
      >();
      for (const line of selected) {
        const year =
          Number(line.voucher_date.slice(0, 4)) -
          (Number(line.voucher_date.slice(5, 7)) < 4 ? 1 : 0);
        const label = `FY ${year}-${String(year + 1).slice(-2)}`;
        const bucket = annual.get(label) || {
          year: label,
          capitalMinor: 0,
          loansMinor: 0,
          personallyPaidMinor: 0,
          returnsMinor: 0,
        };
        const kind = line.reversal_kind || line.kind;
        const credited = line.creditMinor - line.debitMinor;
        if (
          line.code.startsWith("CAPITAL_") &&
          ["capital", "capital_expense"].includes(kind)
        )
          bucket.capitalMinor += credited;
        if (line.code.startsWith("LOAN_") && kind === "loan")
          bucket.loansMinor += credited;
        if (["partner_expense", "capital_expense"].includes(kind))
          bucket.personallyPaidMinor += credited;
        if (["withdrawal", "repayment", "reimbursement"].includes(kind))
          bucket.returnsMinor -= credited;
        annual.set(label, bucket);
      }
      const ownAgreements = agreements
        .filter((a) => Number(a.partner_id) === Number(partner.id))
        .map((a) => {
          const contributed = selected
            .filter(
              (l) =>
                l.code.startsWith("CAPITAL_") &&
                l.voucher_date >= a.from_date &&
                l.voucher_date <= a.to_date,
            )
            .reduce((sum, l) => sum + l.creditMinor - l.debitMinor, 0);
          return {
            ...a,
            contributedMinor: contributed,
            outstandingMinor: Math.max(
              0,
              Number(a.commitment_minor) - contributed,
            ),
          };
        });
      return {
        ...partner,
        id: Number(partner.id),
        openingMinor: opening,
        debitMinor: rows.reduce((s, l) => s + l.debitMinor, 0),
        creditMinor: rows.reduce((s, l) => s + l.creditMinor, 0),
        closingMinor: running,
        rows,
        annual: Array.from(annual.values()).sort((a, b) =>
          a.year.localeCompare(b.year),
        ),
        accounts: balances.filter(
          (a) => Number(a.partner_id) === Number(partner.id),
        ),
        agreements: ownAgreements,
      };
    });
    const reviews = (
      await db.query(
        `SELECT r.*,a.original FROM finance_migration_reviews r JOIN finance_source_archive a
      ON a.workspace_id=r.workspace_id AND a.source_id=r.source_id AND a.source_table='finance_transactions'
      WHERE r.workspace_id=$1 ORDER BY (r.voucher_id IS NULL) DESC,r.id`,
        [workspace],
      )
    ).rows;
    const legacyPartners = partners.map((p) => ({
      id: Number(p.id),
      name: p.name,
      amountMinor: reviews
        .filter((r) =>
          ["partner_investment", "expense"].includes(r.original.kind),
        )
        .reduce(
          (sum, r) =>
            sum +
            (r.original.payments_json || [])
              .filter(
                (x: { partnerId: number }) =>
                  Number(x.partnerId) === Number(p.id),
              )
              .reduce(
                (s: number, x: { amountMinor: number }) =>
                  s + Number(x.amountMinor),
                0,
              ),
          0,
        ),
    }));
    const legacyTotals = {
      investedMinor: legacyPartners.reduce((sum, p) => sum + p.amountMinor, 0),
      bankMinor: reviews
        .filter((r) => r.original.kind === "company_account_entry")
        .reduce(
          (sum, r) =>
            sum +
            (r.original.account_entry_type === "credit" ? 1 : -1) *
              Number(r.original.total_minor),
          0,
        ),
    };
    const originalPartnerAmounts = new Map<number, number>();
    const originalBankByYear = new Map<
      number,
      { creditsMinor: number; debitsMinor: number }
    >();
    const originalYears = new Set<number>();
    const originalSummary = {
      rowCount: 0,
      investedMinor: 0,
      openingMinor: 0,
      creditsMinor: 0,
      debitsMinor: 0,
      closingMinor: 0,
      bankAsOf: null as string | null,
    };
    for (const { original } of reviews) {
      const date = String(original.tx_date);
      if (date > range.to) continue;
      const fiscalYear =
        Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 4 ? 1 : 0);
      originalYears.add(fiscalYear);
      const inPeriod = date >= range.from;
      if (inPeriod) {
        originalSummary.rowCount++;
        if (
          original.kind === "partner_investment" ||
          original.kind === "expense"
        ) {
          for (const payment of original.payments_json || []) {
            const partnerId = Number(payment.partnerId);
            const amount = Number(payment.amountMinor);
            originalPartnerAmounts.set(
              partnerId,
              (originalPartnerAmounts.get(partnerId) || 0) + amount,
            );
          }
        }
      }
      if (original.kind !== "company_account_entry") continue;
      const credit = original.account_entry_type === "credit";
      const amount = Number(original.total_minor);
      const yearTotals = originalBankByYear.get(fiscalYear) ?? {
        creditsMinor: 0,
        debitsMinor: 0,
      };
      if (credit) yearTotals.creditsMinor += amount;
      else yearTotals.debitsMinor += amount;
      originalBankByYear.set(fiscalYear, yearTotals);
      if (!inPeriod) originalSummary.openingMinor += credit ? amount : -amount;
      else if (credit) originalSummary.creditsMinor += amount;
      else originalSummary.debitsMinor += amount;
      if (!originalSummary.bankAsOf || date > originalSummary.bankAsOf)
        originalSummary.bankAsOf = date;
    }
    originalSummary.investedMinor = legacyPartners.reduce(
      (sum, p) => sum + (originalPartnerAmounts.get(p.id) || 0),
      0,
    );
    originalSummary.closingMinor =
      originalSummary.openingMinor +
      originalSummary.creditsMinor -
      originalSummary.debitsMinor;
    const fiscalYears = Array.from(originalYears).sort((a, b) => a - b);
    let closingMinor = 0;
    const originalBankAnnual = fiscalYears.map((year) => {
      const openingMinor = closingMinor;
      const { creditsMinor, debitsMinor } = originalBankByYear.get(year) ?? {
        creditsMinor: 0,
        debitsMinor: 0,
      };
      closingMinor += creditsMinor - debitsMinor;
      return {
        year: `FY ${year}-${String(year + 1).slice(-2)}`,
        openingMinor,
        creditsMinor,
        debitsMinor,
        closingMinor,
      };
    });
    const partnersWithLegacy = partnerStatements.map((partner) => {
      const annual = new Map<number, number>();
      for (const row of reviews) {
        if (!["partner_investment", "expense"].includes(row.original.kind))
          continue;
        const date = String(row.original.tx_date);
        if (date > range.to) continue;
        const year =
          Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 4 ? 1 : 0);
        const amount = (row.original.payments_json || [])
          .filter(
            (allocation: { partnerId: number }) =>
              Number(allocation.partnerId) === partner.id,
          )
          .reduce(
            (sum: number, allocation: { amountMinor: number }) =>
              sum + Number(allocation.amountMinor),
            0,
          );
        if (amount) annual.set(year, (annual.get(year) || 0) + amount);
      }
      return {
        ...partner,
        legacyAnnual: fiscalYears.map((year) => ({
          year: `FY ${year}-${String(year + 1).slice(-2)}`,
          amountMinor: annual.get(year) || 0,
        })),
      };
    });
    const documents = (
      await db.query(
        `SELECT d.*,d.due_date::text,v.voucher_date::text,COALESCE((SELECT sum(s.amount_minor) FROM finance_settlements s
      JOIN finance_vouchers sv ON sv.id=s.voucher_id LEFT JOIN finance_vouchers rv ON rv.id=s.reversed_by_voucher_id
      WHERE s.document_id=d.id AND sv.voucher_date<=$2 AND (rv.id IS NULL OR rv.voucher_date>$2)),0)::text AS settled_minor
      FROM finance_billing_documents d JOIN finance_vouchers v ON v.id=d.voucher_id WHERE d.workspace_id=$1 AND v.voucher_date<=$2 ORDER BY d.due_date,d.id`,
        [workspace, range.to],
      )
    ).rows;
    const advances = (
      await db.query(
        `SELECT a.*,v.voucher_date::text,(a.amount_minor-COALESCE((SELECT sum(x.amount_minor) FROM finance_advance_allocations x
      JOIN finance_vouchers xv ON xv.id=x.voucher_id JOIN finance_settlements s ON s.voucher_id=x.voucher_id LEFT JOIN finance_vouchers rv ON rv.id=s.reversed_by_voucher_id
      WHERE x.advance_id=a.id AND xv.voucher_date<=$2 AND (rv.id IS NULL OR rv.voucher_date>$2)),0)
      -COALESCE((SELECT sum(r.amount_minor) FROM finance_advance_refunds r JOIN finance_vouchers fr ON fr.id=r.voucher_id WHERE r.advance_id=a.id AND fr.voucher_date<=$2),0))::text AS remaining_minor
      FROM finance_bill_advances a JOIN finance_vouchers v ON v.id=a.voucher_id WHERE a.workspace_id=$1 AND v.voucher_date<=$2 ORDER BY a.id`,
        [workspace, range.to],
      )
    ).rows;
    const settlements = (
      await db.query(
        `SELECT s.*,d.number,d.counterparty,v.voucher_date::text FROM finance_settlements s
      JOIN finance_billing_documents d ON d.id=s.document_id JOIN finance_vouchers v ON v.id=s.voucher_id WHERE s.workspace_id=$1 ORDER BY s.id`,
        [workspace],
      )
    ).rows;
    const bankRows = (
      await db.query(
        `SELECT r.*,r.entry_date::text,i.account_id,i.filename FROM finance_bank_rows r JOIN finance_bank_imports i ON i.id=r.import_id WHERE r.workspace_id=$1 ORDER BY r.entry_date,r.id`,
        [workspace],
      )
    ).rows;
    const locks = (
      await db.query(
        "SELECT a.*,a.from_date::text,a.to_date::text FROM finance_period_locks a WHERE workspace_id=$1 ORDER BY a.from_date",
        [workspace],
      )
    ).rows;
    const reconciliations = (
      await db.query(
        `SELECT a.*,a.as_of::text,(EXISTS(SELECT 1 FROM finance_voucher_lines l JOIN finance_vouchers v ON v.id=l.voucher_id
          WHERE l.workspace_id=a.workspace_id AND l.account_id=a.account_id AND v.voucher_date<=a.as_of AND v.created_at>a.created_at)
          OR EXISTS(SELECT 1 FROM finance_bank_rows r JOIN finance_bank_imports i ON i.id=r.import_id
          WHERE r.workspace_id=a.workspace_id AND i.account_id=a.account_id AND r.entry_date<=a.as_of AND (i.created_at>a.created_at OR r.matched_at>a.created_at
          OR EXISTS(SELECT 1 FROM finance_book_audit h WHERE h.workspace_id=a.workspace_id AND h.action='bank.unmatched' AND h.created_at>a.created_at AND h.detail->>'rowId'=r.id::text)))) AS needs_review
          FROM finance_reconciliations a WHERE workspace_id=$1 ORDER BY a.as_of DESC,a.id DESC`,
        [workspace],
      )
    ).rows;
    const auditRows = (
      await db.query(
        "SELECT id,actor_id,action,detail,created_at FROM finance_book_audit WHERE workspace_id=$1 ORDER BY id DESC",
        [workspace],
      )
    ).rows;
    const attachments = (
      await db.query(
        "SELECT id,voucher_id,partner_id,filename,mime,created_at FROM finance_book_documents WHERE workspace_id=$1 ORDER BY id DESC",
        [workspace],
      )
    ).rows;
    const unresolved = reviews.filter((r) => !r.voucher_id).length;
    const income = balances
      .filter((a) => a.account_type === "income")
      .reduce((s, a) => s + a.creditMinor - a.debitMinor, 0);
    const expenses = balances
      .filter((a) => a.account_type === "expense")
      .reduce((s, a) => s + a.debitMinor - a.creditMinor, 0);
    await db.query("COMMIT");
    return {
      initialized: true,
      config,
      range,
      accounts: balances,
      partners: partnersWithLegacy,
      lines: movements.filter((l) => l.voucher_date >= range.from),
      reviews,
      legacyPartners,
      legacyTotals,
      originalSummary: {
        ...originalSummary,
        partners: legacyPartners.map((partner) => ({
          ...partner,
          periodMinor: originalPartnerAmounts.get(partner.id) || 0,
        })),
      },
      originalBankAnnual,
      documents: documents.map((d) => ({
        ...d,
        outstandingMinor: Number(d.amount_minor) - Number(d.settled_minor),
        daysPastDue: Math.max(
          0,
          Math.floor(
            (Date.parse(range.to < currentDate() ? range.to : currentDate()) -
              Date.parse(d.due_date)) /
              86400000,
          ),
        ),
        overdue:
          d.due_date < (range.to < currentDate() ? range.to : currentDate()) &&
          Number(d.amount_minor) > Number(d.settled_minor),
      })),
      bankRows,
      locks,
      reconciliations,
      advances,
      settlements,
      audit: auditRows,
      attachments,
      unresolved,
      provisional: unresolved > 0,
      totals: {
        incomeMinor: income,
        expenseMinor: expenses,
        profitMinor: income - expenses,
        bankOpeningMinor: balances
          .filter((a) => a.is_bank)
          .reduce((s, a) => s + a.openingMinor, 0),
        bankClosingMinor: balances
          .filter((a) => a.is_bank)
          .reduce((s, a) => s + a.closingMinor, 0),
        assetsMinor: balances
          .filter((a) => a.account_type === "asset")
          .reduce((s, a) => s + a.closingMinor, 0),
        liabilitiesMinor: -balances
          .filter((a) => a.account_type === "liability")
          .reduce((s, a) => s + a.closingMinor, 0),
        equityMinor: -balances
          .filter((a) => a.account_type === "equity")
          .reduce((s, a) => s + a.closingMinor, 0),
        retainedMinor: -balances
          .filter((a) => ["income", "expense"].includes(a.account_type))
          .reduce((s, a) => s + a.closingMinor, 0),
      },
    };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
export function canPost(access: AuthAccess) {
  return (
    access.role === "workspace_owner" ||
    access.permissions["finance.post"] === true
  );
}
