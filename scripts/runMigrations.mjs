import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { buildDbSslConfig } from "./lib/dbSsl.mjs";

const migrationsDir = path.join(process.cwd(), "migrations");
const files = (await fs.readdir(migrationsDir))
  .filter((name) => name.endsWith(".sql"))
  .sort((a, b) => a.localeCompare(b));

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: buildDbSslConfig(),
});

const baselineThrough = process.env.MIGRATIONS_BASELINE_THROUGH?.trim() || "";

function normalizeSql(file, sql) {
  if (file !== "0004_applications_stage.sql") return sql;
  return `
BEGIN;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS stage TEXT;
UPDATE applications SET stage = COALESCE(stage, status) WHERE stage IS NULL;
ALTER TABLE applications ALTER COLUMN stage SET NOT NULL;
ALTER TABLE applications ALTER COLUMN stage SET DEFAULT 'Applied';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'applications_stage_check'
  ) THEN
    ALTER TABLE applications
      ADD CONSTRAINT applications_stage_check
      CHECK (stage IN ('Applied', 'Screening', 'Interview', 'Selected', 'Rejected'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS applications_stage_idx ON applications(stage);
CREATE INDEX IF NOT EXISTS applications_stage_updated_at_idx ON applications(stage, updated_at DESC);
COMMIT;
`;
}

function hasExplicitTransaction(sql) {
  return /^\s*(?:--[^\n]*\n|\s|\/\*[\s\S]*?\*\/)*BEGIN\s*;/i.test(sql);
}

await client.connect();
let lockHeld = false;
try {
  // Multiple Railway replicas can start together. Serialize schema changes and
  // their migration markers on the same database connection.
  await client.query("SELECT pg_advisory_lock(127934523, 1)");
  lockHeld = true;

  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      file_name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  if (baselineThrough) {
    const baselineFiles = files.filter((file) => file.localeCompare(baselineThrough) <= 0);
    for (const file of baselineFiles) {
      await client.query(
        `
        INSERT INTO schema_migrations (file_name)
        VALUES ($1)
        ON CONFLICT (file_name) DO NOTHING
        `,
        [file]
      );
    }
  }

  const appliedRes = await client.query(`SELECT file_name FROM schema_migrations`);
  const applied = new Set(appliedRes.rows.map((row) => String(row.file_name)));

  for (const file of files) {
    if (applied.has(file)) {
      process.stdout.write(`[migrate] skip ${file}\n`);
      continue;
    }
    const rawSql = await fs.readFile(path.join(migrationsDir, file), "utf8");
    const sql = normalizeSql(file, rawSql);
    const wrappedInTx = !hasExplicitTransaction(sql);
    process.stdout.write(`[migrate] ${file}\n`);
    try {
      if (wrappedInTx) await client.query("BEGIN");
      await client.query(sql);
      await client.query(`INSERT INTO schema_migrations (file_name) VALUES ($1)`, [file]);
      if (wrappedInTx) await client.query("COMMIT");
    } catch (err) {
      if (wrappedInTx) {
        await client.query("ROLLBACK").catch(() => {});
      }
      throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const ownerEmail = process.env.WORKSPACE_OWNER_EMAIL?.trim().toLowerCase();
  if (ownerEmail) {
    const ownerResult = await client.query(
      `UPDATE users
       SET role = 'workspace_owner', access_scope = 'all', is_active = TRUE,
           deactivated_at = NULL, updated_at = NOW()
       WHERE lower(email) = $1
       RETURNING id, email`,
      [ownerEmail],
    );
    if (ownerResult.rowCount === 0) {
      process.stdout.write(`[owner-bootstrap] user not found for ${ownerEmail}; create or invite the account, then redeploy\n`);
    } else {
      process.stdout.write(`[owner-bootstrap] workspace owner confirmed: ${ownerEmail}\n`);
    }
  }
  process.stdout.write("[migrate] complete\n");
} finally {
  if (lockHeld) {
    await client.query("SELECT pg_advisory_unlock(127934523, 1)").catch(() => {});
  }
  await client.end().catch(() => {});
}
