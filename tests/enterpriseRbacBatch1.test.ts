import { readFileSync } from "fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("@/lib/db", () => ({
  query: async (sql: string, params?: unknown[]) => {
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  },
}));

import { baselineForRole, getEffectivePermissions, loadUserAccess, normalizeRole } from "@/lib/rbac";
import { jobAccessPredicate } from "@/lib/dataScope";

describe("Phase 1 Enterprise Access Control — Batch 1 (Schema, Backfill & Team Scope)", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL DEFAULT 'employee',
        access_scope TEXT DEFAULT 'own',
        is_active BOOLEAN DEFAULT TRUE,
        token_version INT DEFAULT 1,
        employment_status TEXT DEFAULT 'active',
        temporary_password_expires_at TIMESTAMPTZ,
        department TEXT,
        work_location TEXT,
        reporting_manager_user_id BIGINT REFERENCES users(id)
      );
      CREATE TABLE user_permissions (
        user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
        permission_key TEXT NOT NULL,
        allowed BOOLEAN NOT NULL,
        PRIMARY KEY (user_id, permission_key)
      );
      CREATE TABLE jobs (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        created_by_user_id BIGINT REFERENCES users(id)
      );
      CREATE TABLE job_team (
        job_id BIGINT REFERENCES jobs(id),
        user_id BIGINT REFERENCES users(id),
        role TEXT DEFAULT 'recruiter'
      );

      -- Seed existing users BEFORE migration 0142
      INSERT INTO users (full_name, email, role, access_scope, department, work_location) VALUES
        ('Owner User', 'owner@aasthix.com', 'workspace_owner', 'all', 'Executive', 'Hyderabad'),
        ('HR User', 'hr@aasthix.com', 'hr', 'all', 'People Ops', 'Hyderabad'),
        ('Lead Manager', 'lead@aasthix.com', 'hiring_manager', 'team', 'Engineering', 'Bengaluru'),
        ('Senior Recruiter', 'sr@aasthix.com', 'recruiter', 'own', 'Engineering', 'Bengaluru'),
        ('Junior Recruiter', 'jr@aasthix.com', 'recruiter', 'own', 'Talent', 'Hyderabad'),
        ('Old Bot', 'recruitment-bot@aasthix.invalid', 'user', 'own', NULL, NULL);
      UPDATE users SET reporting_manager_user_id = 3 WHERE id = 4;
      UPDATE users SET reporting_manager_user_id = 4 WHERE id = 5;

      -- Existing explicit deny override must survive migration untouched
      INSERT INTO user_permissions (user_id, permission_key, allowed) VALUES (4, 'analytics.view', FALSE);
      INSERT INTO jobs (title, created_by_user_id) VALUES ('Lead Job', 3), ('Subordinate Job', 5), ('HR Job', 2);
    `);

    const sql = readFileSync("migrations/0142_enterprise_org_and_rbac.sql", "utf8");
    // Apply twice to confirm 100% idempotency
    await state.db.exec(sql);
    await state.db.exec(sql);
  }, 25_000);

  afterAll(async () => {
    await state.db?.close();
  });

  it("backfills departments, locations, roles, and group memberships without modifying existing roles or overrides", async () => {
    const depts = await state.db!.query<{ name: string }>("SELECT name FROM departments ORDER BY name ASC");
    expect(depts.rows.map((r) => r.name)).toEqual(["Engineering", "Executive", "People Ops", "Talent"]);

    const locs = await state.db!.query<{ name: string }>("SELECT name FROM locations ORDER BY name ASC");
    expect(locs.rows.map((r) => r.name)).toEqual(["Bengaluru", "Hyderabad"]);

    const linked = await state.db!.query<{ cnt: number }>(
      "SELECT COUNT(*)::int AS cnt FROM users WHERE department_id IS NOT NULL AND location_id IS NOT NULL"
    );
    expect(linked.rows[0].cnt).toBe(5);

    // Bot excluded from groups
    const botMem = await state.db!.query("SELECT 1 FROM user_group_members WHERE user_id = 6");
    expect(botMem.rowCount).toBe(0);

    // Existing deny override preserved
    const override = await state.db!.query<{ allowed: boolean }>(
      "SELECT allowed FROM user_permissions WHERE user_id = 4 AND permission_key = 'analytics.view'"
    );
    expect(override.rows[0].allowed).toBe(false);
  });

  it("supports the interviewer role and unions group roles while honoring explicit deny overrides", async () => {
    expect(normalizeRole("interviewer")).toBe("interviewer");
    const iv = baselineForRole("interviewer");
    expect(iv["interviews.view"]).toBe(true);
    expect(iv["candidates.view"]).toBe(true);
    expect(iv["candidates.manage"]).toBe(false);
    expect(iv["payroll.run"]).toBe(false);

    // Recruiter (user 4) has explicit deny on analytics.view, even when in recruiting_team group
    const effective = getEffectivePermissions("recruiter", new Map([["analytics.view", false]]), ["recruiter"]);
    expect(effective["analytics.view"]).toBe(false);
    expect(effective["candidates.manage"]).toBe(true);

    // Verify loadUserAccess picks up group roles cleanly
    await state.db!.exec(`
      INSERT INTO user_groups (slug, name, is_system) VALUES ('panel_leads', 'Panel Leads', FALSE);
      INSERT INTO user_group_roles (group_id, role_key)
      SELECT id, 'interviewer' FROM user_groups WHERE slug = 'panel_leads';
      INSERT INTO user_group_members (group_id, user_id)
      SELECT id, 4 FROM user_groups WHERE slug = 'panel_leads';
    `);
    const access = await loadUserAccess(4, 1);
    expect(access?.permissions["interviews.view"]).toBe(true);
    expect(access?.permissions["analytics.view"]).toBe(false);
  });

  it("enforces recursive reporting-subtree scoping when access_scope = 'team'", async () => {
    // Lead Manager (id 3) manages Senior (4) who manages Junior (5), NOT HR (2)
    const predicate = jobAccessPredicate("j", "$1");
    const res = await state.db!.query<{ title: string }>(
      `SELECT j.title FROM jobs j WHERE ${predicate} ORDER BY j.id ASC`,
      [3]
    );
    expect(res.rows.map((r) => r.title)).toEqual(["Lead Job", "Subordinate Job"]);
  });
});
