import { createHash } from "node:crypto";
import { pool } from "@/lib/db";
import type { PoolClient } from "pg";
import { FinanceError } from "./books";

// Parents precede children. Workspace and user identities are never replaced.
const tables = [
  "finance_partners",
  "finance_import_batches",
  "finance_transactions",
  "finance_user_preferences",
  "finance_books",
  "finance_book_accounts",
  "finance_source_archive",
  "finance_vouchers",
  "finance_voucher_lines",
  "finance_migration_reviews",
  "finance_book_commands",
  "finance_partner_agreements",
  "finance_period_locks",
  "finance_billing_documents",
  "finance_settlements",
  "finance_bill_advances",
  "finance_advance_allocations",
  "finance_advance_refunds",
  "finance_bank_imports",
  "finance_bank_rows",
  "finance_reconciliations",
  "finance_book_documents",
  "finance_book_audit",
] as const;
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}
const checksum = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
type Archive = {
  schemaVersion: 2;
  exportedAt: string;
  workspaceId: number;
  workspace: Record<string, unknown>;
  tables: Record<string, Array<Record<string, unknown>>>;
  restoreHistory: Array<Record<string, unknown>>;
  checksum: string;
};
async function capture(
  db: PoolClient,
  workspace: number,
  includeHistory = true,
): Promise<Archive> {
  await db.query("SET LOCAL TIME ZONE 'UTC'");
  const record = (
    await db.query(
      "SELECT to_jsonb(t) AS row FROM finance_workspaces t WHERE id=$1",
      [workspace],
    )
  ).rows[0]?.row;
  if (!record) throw new FinanceError("Finance workspace not found.");
  const data: Archive = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    workspaceId: workspace,
    workspace: record,
    tables: {},
    restoreHistory: [],
    checksum: "",
  };
  for (const table of tables) {
    if (
      !(await db.query("SELECT to_regclass($1) AS present", [table])).rows[0]
        .present
    )
      continue;
    const order =
      table === "finance_books"
        ? "workspace_id"
        : table === "finance_book_commands"
          ? "idempotency_key"
          : "id";
    data.tables[table] = (
      await db.query(
        `SELECT to_jsonb(t) AS row FROM ${table} t WHERE workspace_id=$1 ORDER BY ${order}`,
        [workspace],
      )
    ).rows.map((r) => r.row);
  }
  if (includeHistory) {
    data.restoreHistory = (
      await db.query(
        "SELECT to_jsonb(h) AS row FROM finance_restore_history h WHERE workspace_id=$1 ORDER BY id",
        [workspace],
      )
    ).rows.map((row) => row.row);
  }
  data.checksum = checksum({ ...data, checksum: "" });
  return data;
}
export async function exportBookBackup(workspace: number) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await capture(db, workspace);
    await db.query("COMMIT");
    return data;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
export function validateArchive(raw: unknown, workspace: number): Archive {
  const data = raw as Archive;
  if (
    !data ||
    data.schemaVersion !== 2 ||
    data.workspaceId !== workspace ||
    Number(data.workspace?.id) !== workspace ||
    !data.tables ||
    !Array.isArray(data.restoreHistory) ||
    data.checksum !== checksum({ ...data, checksum: "" })
  )
    throw new FinanceError(
      "Backup format, workspace or checksum does not match.",
    );
  if (data.restoreHistory.some((row) => Number(row.workspace_id) !== workspace))
    throw new FinanceError(
      "Backup recovery history belongs to another workspace.",
    );
  for (const table of tables) {
    const rows = data.tables[table];
    if (!Array.isArray(rows))
      throw new FinanceError("The archive is incomplete for " + table + ".");
    if (rows.some((row) => Number(row.workspace_id) !== workspace))
      throw new FinanceError(
        "Backup contains a record from a different workspace.",
      );
  }
  if (
    Object.keys(data.tables).some(
      (name) => !tables.includes(name as (typeof tables)[number]),
    )
  )
    throw new FinanceError("Backup contains unsupported tables.");
  return data;
}
export async function previewBookRestore(raw: unknown, workspace: number) {
  const data = validateArchive(raw, workspace);
  return {
    checksum: data.checksum,
    exportedAt: data.exportedAt,
    workspaceName: data.workspace.name,
    tables: Object.entries(data.tables).map(([table, rows]) => ({
      table,
      count: rows.length,
    })),
    warning:
      "Restoring replaces Finance records in this workspace. A pre-restore archive is retained.",
  };
}
export async function restoreBookBackup(
  raw: unknown,
  workspace: number,
  actor: number,
  confirmation: string,
) {
  const data = validateArchive(raw, workspace);
  if (confirmation !== data.checksum)
    throw new FinanceError(
      "Preview this exact archive and confirm its checksum before restoring.",
    );
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [workspace]);
    // Prevent ordinary writes through older Finance routes while capturing the previous state.
    await db.query(
      "LOCK TABLE finance_transactions,finance_partners,finance_import_batches,finance_user_preferences IN SHARE ROW EXCLUSIVE MODE",
    );
    const previous = await capture(db, workspace, false);
    for (const item of data.restoreHistory) {
      const existing = (
        await db.query(
          "SELECT workspace_id,to_jsonb(h) AS row FROM finance_restore_history h WHERE id=$1",
          [item.id],
        )
      ).rows[0];
      if (
        existing &&
        (Number(existing.workspace_id) !== workspace ||
          checksum(existing.row) !== checksum(item))
      ) {
        throw new FinanceError(
          "Recovery history identifiers conflict with existing records.",
        );
      }
      if (!existing)
        await db.query(
          "INSERT INTO finance_restore_history SELECT * FROM jsonb_populate_record(NULL::finance_restore_history,$1::jsonb)",
          [JSON.stringify(item)],
        );
    }
    await db.query(
      "SELECT setval(pg_get_serial_sequence('finance_restore_history','id'),GREATEST(COALESCE((SELECT max(id) FROM finance_restore_history),1),1),true)",
    );
    const history = (
      await db.query(
        "INSERT INTO finance_restore_history(workspace_id,actor_id,previous_archive,restored_checksum) VALUES($1,$2,$3::jsonb,$4) RETURNING id",
        [workspace, actor, JSON.stringify(previous), data.checksum],
      )
    ).rows[0];
    await db.query("SET LOCAL finance.verified_restore='on'");
    for (const table of [...tables].reverse())
      await db.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspace]);
    for (const table of tables) {
      const rows = data.tables[table];
      if (!rows.length) continue;
      const columns = (
        await db.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
          [table],
        )
      ).rows.map((r) => `"${r.column_name}"`);
      await db.query(
        `INSERT INTO ${table}(${columns.join(",")}) SELECT ${columns.join(",")} FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,
        [JSON.stringify(rows)],
      );
      if (columns.includes('"id"'))
        await db.query(
          `SELECT setval(pg_get_serial_sequence($1,'id'),GREATEST(COALESCE((SELECT max(id) FROM ${table}),1),1),true)`,
          [table],
        );
    }
    await db.query(
      "UPDATE finance_workspaces SET name=$2,currency=$3,is_active=$4,created_at=$5,updated_at=$6 WHERE id=$1",
      [
        workspace,
        data.workspace.name,
        data.workspace.currency,
        data.workspace.is_active,
        data.workspace.created_at,
        data.workspace.updated_at,
      ],
    );
    const restored = await capture(db, workspace);
    if (checksum(restored.tables) !== checksum(data.tables))
      throw new FinanceError(
        "Restored records do not exactly match the archive.",
      );
    await db.query("COMMIT");
    return {
      restored: true,
      historyId: Number(history.id),
      checksum: data.checksum,
    };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
