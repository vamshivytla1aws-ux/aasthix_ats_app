import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { parseCsv } from "@/lib/hrms/csv";
import { audit, checkPeriod, dateOnly, FinanceError, money } from "./books";

export function parseStatement(csv: string) {
  if (typeof csv !== "string" || csv.length > 2_000_000)
    throw new FinanceError("Choose a bank CSV up to 2 MB.");
  const rows = parseCsv(csv.replace(/^\uFEFF/, ""));
  if (rows.length < 2 || rows.length > 10001)
    throw new FinanceError("Import 1 to 10,000 bank rows.");
  if (
    rows[0].join(",").toLowerCase() !==
    "date,description,reference,money_in,money_out"
  )
    throw new FinanceError(
      "Use CSV columns date,description,reference,money_in,money_out.",
    );
  const valid: Array<{
    date: string;
    description: string;
    reference: string;
    signedMinor: number;
    rowNumber: number;
    fingerprint: string;
  }> = [];
  const errors: Array<{ row: number; message: string }> = [];
  for (let i = 1; i < rows.length; i++) {
    try {
      const [date, description, reference, moneyIn, moneyOut] = rows[i];
      dateOnly(date);
      if (rows[i].length !== 5 || !description)
        throw new FinanceError("Check the row's columns and description.");
      const paise = (value: string) => {
        if (value === "") return 0;
        const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
        if (!m)
          throw new FinanceError("Amounts require up to two decimal places.");
        const whole = Number(m[1]);
        const frac = Number((m[2] ?? "").padEnd(2, "0"));
        return money(whole * 100 + frac, true);
      };
      const income = paise(moneyIn),
        outgo = paise(moneyOut);
      if (income > 0 === outgo > 0)
        throw new FinanceError("Enter money in or money out.");
      const entry = {
        date,
        description,
        reference,
        signedMinor: income - outgo,
        rowNumber: i + 1,
      };
      valid.push({
        ...entry,
        fingerprint: createHash("sha256")
          .update(
            JSON.stringify([date, description, reference, income - outgo]),
          )
          .digest("hex"),
      });
    } catch (error) {
      errors.push({
        row: i + 1,
        message: error instanceof Error ? error.message : "Invalid row.",
      });
    }
  }
  return { rows: valid, errors };
}
export async function importStatement(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: {
    accountId: number;
    filename: string;
    csv: string;
    preview?: boolean;
    confirmedDuplicateRows?: number[];
    duplicateReviewNote?: string;
  },
) {
  const account = (
    await db.query(
      "SELECT id FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND is_bank=true AND active=true",
      [workspace, input.accountId],
    )
  ).rows[0];
  if (!account) throw new FinanceError("Choose a bank or cash account.");
  const parsed = parseStatement(input.csv);
  const existing = (
    await db.query(
      "SELECT r.fingerprint FROM finance_bank_rows r JOIN finance_bank_imports i ON i.id=r.import_id WHERE r.workspace_id=$1 AND i.account_id=$2",
      [workspace, input.accountId],
    )
  ).rows;
  const known = new Set(existing.map((r) => r.fingerprint));
  const within = new Set<string>();
  const duplicates = parsed.rows.filter((row) => {
    const duplicate = known.has(row.fingerprint) || within.has(row.fingerprint);
    within.add(row.fingerprint);
    return duplicate;
  });
  const result = {
    validRows: parsed.rows.length,
    errors: parsed.errors,
    duplicates: duplicates.map((row) => row.rowNumber),
  };
  if (input.preview) return result;
  if (parsed.errors.length)
    throw new FinanceError("Correct all rejected rows before importing.");
  const reviewed =
    Array.isArray(input.confirmedDuplicateRows) &&
    input.duplicateReviewNote?.trim() &&
    duplicates.every((row) =>
      input.confirmedDuplicateRows!.includes(row.rowNumber),
    );
  if (duplicates.length && !reviewed)
    throw new FinanceError(
      "Possible duplicate rows require review. Import an explicitly deduplicated statement.",
    );
  for (const row of parsed.rows) await checkPeriod(db, workspace, row.date);
  const sha = createHash("sha256").update(input.csv).digest("hex");
  const record = (
    await db.query(
      "INSERT INTO finance_bank_imports(workspace_id,account_id,filename,sha256,source_text,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
      [workspace, input.accountId, input.filename, sha, input.csv, actor],
    )
  ).rows[0];
  for (const row of parsed.rows)
    await db.query(
      "INSERT INTO finance_bank_rows(workspace_id,import_id,row_number,entry_date,description,reference,signed_minor,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        workspace,
        record.id,
        row.rowNumber,
        row.date,
        row.description,
        row.reference,
        row.signedMinor,
        row.fingerprint,
      ],
    );
  await audit(db, workspace, actor, "bank.imported", {
    id: record.id,
    count: parsed.rows.length,
    sha256: sha,
    confirmedDuplicateRows: input.confirmedDuplicateRows || [],
    duplicateReviewNote: input.duplicateReviewNote || null,
  });
  return { ...result, importId: Number(record.id) };
}
export async function matchStatement(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: { rowId: number; lineId?: number; note?: string },
) {
  const row = (
    await db.query(
      "SELECT r.*,i.account_id FROM finance_bank_rows r JOIN finance_bank_imports i ON i.id=r.import_id WHERE r.workspace_id=$1 AND r.id=$2 FOR UPDATE OF r",
      [workspace, input.rowId],
    )
  ).rows[0];
  if (!row) throw new FinanceError("Bank row not found.");
  await checkPeriod(
    db,
    workspace,
    row.entry_date instanceof Date
      ? row.entry_date.toISOString().slice(0, 10)
      : String(row.entry_date).slice(0, 10),
  );
  if (!input.lineId) {
    if (!input.note?.trim())
      throw new FinanceError("Explain why the match is being removed.");
    await db.query(
      "UPDATE finance_bank_rows SET matched_line_id=NULL,matched_by=NULL,matched_at=NULL WHERE id=$1",
      [row.id],
    );
  } else {
    const line = (
      await db.query(
        "SELECT l.*,v.voucher_date::text FROM finance_voucher_lines l JOIN finance_vouchers v ON v.id=l.voucher_id WHERE l.workspace_id=$1 AND l.id=$2",
        [workspace, input.lineId],
      )
    ).rows[0];
    if (
      !line ||
      Number(line.account_id) !== Number(row.account_id) ||
      Number(line.debit_minor) - Number(line.credit_minor) !==
        Number(row.signed_minor)
    ) {
      throw new FinanceError(
        "Match a voucher line from this bank account with the same money direction and amount.",
      );
    }
    await checkPeriod(db, workspace, line.voucher_date);
    if (row.matched_line_id && Number(row.matched_line_id) !== input.lineId)
      throw new FinanceError("Remove the existing match first.", 409);
    await db.query(
      "UPDATE finance_bank_rows SET matched_line_id=$1,matched_by=$2,matched_at=NOW() WHERE id=$3",
      [input.lineId, actor, row.id],
    );
  }
  await audit(
    db,
    workspace,
    actor,
    input.lineId ? "bank.matched" : "bank.unmatched",
    input,
  );
  return { matched: Boolean(input.lineId) };
}
export async function reconcileBank(
  db: PoolClient,
  workspace: number,
  actor: number,
  input: { accountId: number; date: string; statementMinor: number },
) {
  dateOnly(input.date);
  if (!Number.isSafeInteger(input.statementMinor))
    throw new FinanceError("Enter a valid bank statement closing balance.");
  await checkPeriod(db, workspace, input.date);
  const account = (
    await db.query(
      "SELECT 1 FROM finance_book_accounts WHERE workspace_id=$1 AND id=$2 AND is_bank=true",
      [workspace, input.accountId],
    )
  ).rows[0];
  if (!account) throw new FinanceError("Bank account not found.");
  const unmatched = (
    await db.query(
      `SELECT 1 FROM finance_bank_rows r JOIN finance_bank_imports i ON i.id=r.import_id WHERE r.workspace_id=$1 AND i.account_id=$2 AND r.entry_date<=$3 AND r.matched_line_id IS NULL`,
      [workspace, input.accountId, input.date],
    )
  ).rowCount;
  if (unmatched)
    throw new FinanceError(
      "Match all statement rows through this date before reconciling.",
    );
  const result = (
    await db.query(
      `SELECT COALESCE(sum(l.debit_minor-l.credit_minor),0)::text AS book,
    COALESCE(sum(CASE WHEN r.id IS NULL OR r.entry_date>$3 THEN l.debit_minor ELSE 0 END),0)::text AS debit,
    COALESCE(sum(CASE WHEN r.id IS NULL OR r.entry_date>$3 THEN l.credit_minor ELSE 0 END),0)::text AS credit
    FROM finance_voucher_lines l JOIN finance_vouchers v ON v.id=l.voucher_id LEFT JOIN finance_bank_rows r ON r.matched_line_id=l.id
    WHERE l.workspace_id=$1 AND l.account_id=$2 AND v.voucher_date<=$3`,
      [workspace, input.accountId, input.date],
    )
  ).rows[0];
  const bookVal = Number(result.book);
  const debitVal = Number(result.debit);
  const creditVal = Number(result.credit);
  if (
    !Number.isSafeInteger(bookVal) ||
    !Number.isSafeInteger(debitVal) ||
    !Number.isSafeInteger(creditVal)
  ) {
    throw new FinanceError("Reconciliation balance exceeds safe integer range.");
  }
  if (bookVal - debitVal + creditVal !== input.statementMinor)
    throw new FinanceError(
      "Statement balance does not reconcile with the book balance and outstanding entries.",
    );
  await db.query(
    "INSERT INTO finance_reconciliations(workspace_id,account_id,as_of,statement_minor,book_minor,outstanding_debit_minor,outstanding_credit_minor,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      workspace,
      input.accountId,
      input.date,
      input.statementMinor,
      result.book,
      result.debit,
      result.credit,
      actor,
    ],
  );
  await audit(db, workspace, actor, "bank.reconciled", input);
  return { reconciled: true };
}
