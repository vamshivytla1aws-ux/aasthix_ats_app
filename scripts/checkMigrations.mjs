import fs from "node:fs/promises";
import path from "node:path";

const LEGACY_DUPLICATE_PREFIXES = new Set(["0071", "0085"]);
const migrationsDir = path.join(process.cwd(), "migrations");

const entries = (await fs.readdir(migrationsDir))
  .filter((name) => name.endsWith(".sql"))
  .sort((a, b) => a.localeCompare(b));

if (entries.length === 0) {
  console.error("[check-migrations] No SQL migrations found.");
  process.exit(1);
}

const byPrefix = new Map();
const errors = [];

for (const file of entries) {
  const match = file.match(/^(\d{4})_[a-z0-9_]+\.sql$/i);
  if (!match) {
    errors.push(`Invalid migration filename format: ${file}`);
    continue;
  }
  const prefix = match[1];
  const list = byPrefix.get(prefix) || [];
  list.push(file);
  byPrefix.set(prefix, list);

  const buf = await fs.readFile(path.join(migrationsDir, file));
  if (buf.length === 0) {
    errors.push(`Empty migration file: ${file}`);
  }
  if (buf.includes(0)) {
    errors.push(`NUL byte detected (possible UTF-16 encoding): ${file}`);
  }
}

for (const [prefix, files] of byPrefix.entries()) {
  if (files.length > 1 && !LEGACY_DUPLICATE_PREFIXES.has(prefix)) {
    errors.push(`Duplicate migration prefix ${prefix}: ${files.join(", ")}`);
  }
}

if (errors.length > 0) {
  console.error("[check-migrations] FAILED:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

console.log(`[check-migrations] OK (${entries.length} files, ${LEGACY_DUPLICATE_PREFIXES.size} grandfathered legacy prefixes)`);
