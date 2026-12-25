import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  executePermanentEmployeeDelete,
  inspectEmployeeDeleteBlockers,
  isPermanentDeleteAllowedRole,
  type Queryable,
} from "@/lib/hrms/employeePermanentDelete";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Permanent employee delete (RBAC, safety blockers, force delete & PGlite transaction)", () => {
  let db: PGlite;
  let client: Queryable;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'employee',
        employee_code TEXT DEFAULT '',
        employment_status TEXT NOT NULL DEFAULT 'active',
        reporting_manager_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE app_audit_events (
        id BIGSERIAL PRIMARY KEY,
        actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        metadata JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE user_permissions (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        permission_key TEXT NOT NULL,
        allowed BOOLEAN NOT NULL
      );
      CREATE TABLE salary_structures (
        id BIGSERIAL PRIMARY KEY,
        employee_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        payroll_package JSONB
      );
      CREATE TABLE payslips (
        id BIGSERIAL PRIMARY KEY,
        employee_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        salary_structure_id BIGINT NOT NULL REFERENCES salary_structures(id) ON DELETE CASCADE,
        month INT NOT NULL,
        year INT NOT NULL
      );
      CREATE TABLE payroll_runs (
        id BIGSERIAL PRIMARY KEY,
        month INT NOT NULL,
        year INT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE hrms_employee_tax_versions (
        id BIGSERIAL PRIMARY KEY,
        employee_id BIGINT NOT NULL REFERENCES users(id),
        financial_year TEXT NOT NULL,
        approved_by BIGINT NOT NULL REFERENCES users(id)
      );
      CREATE TABLE custom_restrict_ledger (
        id BIGSERIAL PRIMARY KEY,
        created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT
      );

      -- Real immutability triggers matching migration 0114
      CREATE OR REPLACE FUNCTION hrms_immutable_payroll_version() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Approved payroll versions cannot be changed'; END $$;
      CREATE TRIGGER immutable_employee_tax BEFORE UPDATE OR DELETE ON hrms_employee_tax_versions
        FOR EACH ROW EXECUTE FUNCTION hrms_immutable_payroll_version();

      CREATE OR REPLACE FUNCTION hrms_protect_approved_structure() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.payroll_package IS NOT NULL THEN RAISE EXCEPTION 'Approved CTC versions are immutable'; END IF;
        IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
      END $$;
      CREATE TRIGGER protect_approved_ctc BEFORE UPDATE OR DELETE ON salary_structures
        FOR EACH ROW EXECUTE FUNCTION hrms_protect_approved_structure();

      INSERT INTO users (id, full_name, email, role, employee_code) VALUES
        (1, 'Owner User', 'owner@test.local', 'workspace_owner', 'EMP-1'),
        (2, 'Admin User', 'admin@test.local', 'admin', 'EMP-2'),
        (3, 'Clean Test Employee', 'clean@test.local', 'employee', 'EMP-3'),
        (4, 'QA Test Employee', 'qa@test.local', 'employee', 'EMP-4'),
        (5, 'Manager Employee', 'mgr@test.local', 'manager', 'EMP-5'),
        (6, 'Direct Report', 'report@test.local', 'employee', 'EMP-6'),
        (7, 'Restrict Ref Employee', 'ledger@test.local', 'employee', 'EMP-7'),
        (8, 'Locked Payroll Employee', 'locked@test.local', 'employee', 'EMP-8');
      UPDATE users SET reporting_manager_user_id = 5 WHERE id = 6;
      INSERT INTO user_permissions (user_id, permission_key, allowed) VALUES (3, 'candidates.view', true);
      INSERT INTO salary_structures (id, employee_id, payroll_package) VALUES
        (10, 4, '{"annual_ctc": 2500000}'::jsonb),
        (11, 8, '{"annual_ctc": 1800000}'::jsonb);
      INSERT INTO payslips (id, employee_id, salary_structure_id, month, year) VALUES
        (20, 4, 10, 12, 2026),
        (21, 8, 11, 11, 2026);
      INSERT INTO payroll_runs (month, year, status) VALUES
        (11, 2026, 'locked'),
        (12, 2026, 'draft');
      INSERT INTO hrms_employee_tax_versions (employee_id, financial_year, approved_by) VALUES (4, 'FY 2026-27', 1);
      INSERT INTO custom_restrict_ledger (created_by) VALUES (7);
    `);
    client = {
      query: (text: string, values?: unknown[]) => db.query(text, values),
    } as unknown as Queryable;
  }, 25_000);

  afterAll(async () => {
    await db?.close();
  });

  it("restricts permanent delete strictly to admin and workspace_owner", () => {
    expect(isPermanentDeleteAllowedRole("workspace_owner")).toBe(true);
    expect(isPermanentDeleteAllowedRole("admin")).toBe(true);
    expect(isPermanentDeleteAllowedRole("hr")).toBe(false);
    expect(isPermanentDeleteAllowedRole("recruiter")).toBe(false);
    expect(isPermanentDeleteAllowedRole("employee")).toBe(false);
  });

  it("blocks self-delete, workspace_owner delete, and non-admin callers", async () => {
    const selfRes = await executePermanentEmployeeDelete(client, {
      employeeId: 2,
      actorUserId: 2,
      actorRole: "admin",
      confirmEmail: "admin@test.local",
    });
    expect(selfRes.ok).toBe(false);
    if (!selfRes.ok) expect(selfRes.status).toBe(409);

    const ownerRes = await executePermanentEmployeeDelete(client, {
      employeeId: 1,
      actorUserId: 2,
      actorRole: "admin",
      confirmEmail: "owner@test.local",
    });
    expect(ownerRes.ok).toBe(false);
    if (!ownerRes.ok) expect(ownerRes.status).toBe(403);

    const hrRes = await executePermanentEmployeeDelete(client, {
      employeeId: 3,
      actorUserId: 99,
      actorRole: "hr",
      confirmEmail: "clean@test.local",
    });
    expect(hrRes.ok).toBe(false);
    if (!hrRes.ok) expect(hrRes.status).toBe(403);
  });

  it("separates purgeable per-employee payroll/HR records from hard blockers", async () => {
    const qa = await inspectEmployeeDeleteBlockers(client, {
      employeeId: 4,
      actorUserId: 1,
      actorRole: "workspace_owner",
    });
    expect(qa?.can_delete).toBe(false);
    expect(qa?.can_force_delete).toBe(true);
    expect(qa?.hard_blockers).toHaveLength(0);
    expect(qa?.purgeable_records.map((r) => r.key)).toEqual(
      expect.arrayContaining(["salary_structures", "payslips", "hrms_employee_tax_versions"]),
    );

    const locked = await inspectEmployeeDeleteBlockers(client, {
      employeeId: 8,
      actorUserId: 1,
      actorRole: "workspace_owner",
    });
    expect(locked?.can_delete).toBe(false);
    expect(locked?.can_force_delete).toBe(false);
    expect(locked?.hard_blockers.some((b) => b.key === "payroll_runs.locked" && b.count === 1)).toBe(true);

    const mgr = await inspectEmployeeDeleteBlockers(client, {
      employeeId: 5,
      actorUserId: 1,
      actorRole: "workspace_owner",
    });
    expect(mgr?.can_force_delete).toBe(false);
    expect(mgr?.hard_blockers.some((b) => b.key === "users.reporting_manager_user_id" && b.count === 1)).toBe(true);

    const restrict = await inspectEmployeeDeleteBlockers(client, {
      employeeId: 7,
      actorUserId: 1,
      actorRole: "workspace_owner",
    });
    expect(restrict?.can_force_delete).toBe(false);
    expect(restrict?.hard_blockers.some((b) => b.key.startsWith("custom_restrict_ledger") && b.count === 1)).toBe(true);
  });

  it("force-deletes QA employee with immutability triggers, restores triggers, and keeps hard blockers blocked", async () => {
    // Plain delete without purgeLinkedRecords still blocks
    const plainBlocked = await executePermanentEmployeeDelete(client, {
      employeeId: 4,
      actorUserId: 1,
      actorRole: "workspace_owner",
      confirmEmail: "qa@test.local",
      purgeLinkedRecords: false,
    });
    expect(plainBlocked.ok).toBe(false);
    if (!plainBlocked.ok) expect(plainBlocked.code).toBe("HAS_LINKED_RECORDS");

    // Hard blocker remains blocked even with purgeLinkedRecords: true
    const lockedAttempt = await executePermanentEmployeeDelete(client, {
      employeeId: 8,
      actorUserId: 1,
      actorRole: "workspace_owner",
      confirmEmail: "locked@test.local",
      purgeLinkedRecords: true,
    });
    expect(lockedAttempt.ok).toBe(false);
    if (!lockedAttempt.ok) expect(lockedAttempt.code).toBe("HAS_HARD_BLOCKERS");

    // Explicit force delete succeeds cleanly on draft QA employee
    const forceRes = await executePermanentEmployeeDelete(client, {
      employeeId: 4,
      actorUserId: 1,
      actorRole: "workspace_owner",
      confirmEmail: "QA@test.local",
      purgeLinkedRecords: true,
    });
    expect(forceRes.ok).toBe(true);
    if (forceRes.ok) {
      expect(forceRes.purged_records.map((r) => r.key)).toEqual(
        expect.arrayContaining(["salary_structures", "payslips", "hrms_employee_tax_versions"]),
      );
    }

    expect((await db.query(`SELECT id FROM users WHERE id = 4`)).rows).toHaveLength(0);
    expect((await db.query(`SELECT id FROM salary_structures WHERE employee_id = 4`)).rows).toHaveLength(0);
    expect((await db.query(`SELECT id FROM payslips WHERE employee_id = 4`)).rows).toHaveLength(0);
    expect((await db.query(`SELECT id FROM hrms_employee_tax_versions WHERE employee_id = 4`)).rows).toHaveLength(0);

    // Immutability triggers MUST be re-enabled ('O' = origin enabled)
    const triggers = await db.query(
      `SELECT tgname, tgenabled FROM pg_trigger WHERE tgname IN ('immutable_employee_tax', 'protect_approved_ctc') ORDER BY tgname`,
    );
    expect(triggers.rows).toEqual([
      { tgname: "immutable_employee_tax", tgenabled: "O" },
      { tgname: "protect_approved_ctc", tgenabled: "O" },
    ]);

    const audit = await db.query(
      `SELECT actor_user_id, metadata FROM app_audit_events WHERE action = 'hrms.employee.permanently_deleted'`,
    );
    expect(audit.rows).toHaveLength(1);
    expect((audit.rows[0] as { metadata: { deleted_email: string; purged_linked_records: unknown[] } }).metadata.deleted_email).toBe("qa@test.local");
    expect((audit.rows[0] as { metadata: { purged_linked_records: unknown[] } }).metadata.purged_linked_records.length).toBeGreaterThanOrEqual(3);
  });

  it("requires exact confirmEmail and deletes clean employee atomically", async () => {
    const mismatch = await executePermanentEmployeeDelete(client, {
      employeeId: 3,
      actorUserId: 1,
      actorRole: "workspace_owner",
      confirmEmail: "wrong@test.local",
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.code).toBe("CONFIRM_EMAIL_MISMATCH");

    const okRes = await executePermanentEmployeeDelete(client, {
      employeeId: 3,
      actorUserId: 1,
      actorRole: "workspace_owner",
      confirmEmail: "CLEAN@test.local",
    });
    expect(okRes.ok).toBe(true);
    expect((await db.query(`SELECT id FROM users WHERE id = 3`)).rows).toHaveLength(0);
  });

  it("wires purgeLinkedRecords across API route and modal UI", () => {
    const route = read("app/api/hrms/employees/[id]/permanent/route.ts");
    expect(route).toContain("purgeLinkedRecords");
    expect(route).toContain("private, no-store");

    const modal = read("components/hrms/DeleteEmployeeModal.tsx");
    expect(modal).toContain("purgeLinkedRecords");
    expect(modal).toContain("Delete employee & records");
  });
});
