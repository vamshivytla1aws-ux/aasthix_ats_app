#!/usr/bin/env node
/**
 * Safe dry-run & backfill script for migrating existing users into
 * Phase 1 Enterprise Access Control (departments, locations, business units, and groups).
 *
 * Usage:
 *   node scripts/migrateEnterpriseAccess.mjs --dry-run
 *   node scripts/migrateEnterpriseAccess.mjs --apply
 *
 * Reads DATABASE_URL from env (or .env.local if present in non-production).
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import dotenv from "dotenv";
import { buildDbSslConfig } from "./lib/dbSsl.mjs";

if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: ".env.local" });
  dotenv.config();
}

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const dryRun = !apply || args.has("--dry-run");

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error("ERROR: DATABASE_URL is not set.");
  process.exit(1);
}

const GROUP_BY_ROLE = {
  workspace_owner: "leadership",
  owner: "leadership",
  admin: "leadership",
  administrator: "leadership",
  hr: "hr_people_ops",
  recruiter: "recruiting_team",
  coordinator: "recruiting_team",
  hiring_manager: "hiring_managers",
  manager: "hiring_managers",
  interviewer: "interviewers",
};

async function main() {
  const isLocal = dbUrl.includes("localhost") || dbUrl.includes("127.0.0.1");
  const ssl = isLocal ? false : buildDbSslConfig({ ...process.env, DB_SSL: process.env.DB_SSL || "true" });
  const client = new pg.Client({ connectionString: dbUrl, ssl });
  await client.connect();
  try {
    console.log(`\n=== Enterprise Access Control User Migration (${dryRun ? "DRY RUN — no writes" : "APPLY MODE"}) ===\n`);

    const usersRes = await client.query(`
      SELECT id, full_name, email, role, COALESCE(access_scope, 'own') AS access_scope,
             COALESCE(is_active, TRUE) AS is_active,
             department, work_location
      FROM users
      WHERE LOWER(email) <> 'recruitment-bot@aasthix.invalid'
      ORDER BY id ASC
    `);

    const users = usersRes.rows;
    const activeUsers = users.filter((u) => u.is_active);
    const deptSet = new Set();
    const locSet = new Set();
    const roleCounts = {};

    for (const u of users) {
      const r = String(u.role || "user").toLowerCase();
      roleCounts[r] = (roleCounts[r] || 0) + 1;
      if (u.department && String(u.department).trim()) deptSet.add(String(u.department).trim());
      if (u.work_location && String(u.work_location).trim()) locSet.add(String(u.work_location).trim());
    }

    console.log(`Total non-bot users: ${users.length} (Active: ${activeUsers.length}, Inactive: ${users.length - activeUsers.length})`);
    console.log("Role breakdown:", roleCounts);
    console.log(`Departments to sync (${deptSet.size}):`, [...deptSet].sort());
    console.log(`Locations to sync (${locSet.size}):`, [...locSet].sort());
    console.log("\nPreview of group assignments (first 25 active users):");
    for (const u of activeUsers.slice(0, 25)) {
      const r = String(u.role || "user").toLowerCase();
      const extraGroup = GROUP_BY_ROLE[r] || null;
      const groups = ["all_employees", ...(extraGroup ? [extraGroup] : [])].join(", ");
      console.log(`  #${u.id} ${u.email} [${r} / ${u.access_scope}] -> dept="${u.department || "-"}" loc="${u.work_location || "-"}" groups=[${groups}]`);
    }
    if (activeUsers.length > 25) {
      console.log(`  ...and ${activeUsers.length - 25} more active users.`);
    }

    const permsCount = await client.query(`SELECT COUNT(*)::int AS cnt FROM user_permissions`);
    console.log(`\nExisting explicit user_permissions overrides preserved untouched: ${permsCount.rows[0].cnt}`);

    if (dryRun) {
      console.log("\nDRY RUN complete. No database changes were made.");
      console.log("To apply schema + backfill safely, run: node scripts/migrateEnterpriseAccess.mjs --apply\n");
      return;
    }

    const sql = readFileSync("migrations/0142_enterprise_org_and_rbac.sql", "utf8");
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");

    const verify = await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM departments) AS departments,
        (SELECT COUNT(*)::int FROM locations) AS locations,
        (SELECT COUNT(*)::int FROM business_units) AS business_units,
        (SELECT COUNT(*)::int FROM rbac_roles) AS roles,
        (SELECT COUNT(*)::int FROM user_groups) AS groups,
        (SELECT COUNT(*)::int FROM user_group_members) AS memberships,
        (SELECT COUNT(*)::int FROM users WHERE department_id IS NOT NULL) AS users_with_dept,
        (SELECT COUNT(*)::int FROM users WHERE location_id IS NOT NULL) AS users_with_loc
    `);
    console.log("\nAPPLY complete! Current database state:");
    console.table(verify.rows);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Migration failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  } finally {
    await client.end();
  }
}

main();
