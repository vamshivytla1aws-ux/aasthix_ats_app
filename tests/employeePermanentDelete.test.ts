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

describe("Permanent employee delete (RBAC, safety blockers & PGlite transaction)", () => {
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
        annual_ctc NUMERIC NOT NULL DEFAULT 0
      );
      CREATE TABLE custom_restrict_ledger (
        id BIGSERIAL PRIMARY KEY,
        created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT
      );

      INSERT INTO users (id, full_name, email, role, employee_code) VALUES
        (1, 'Owner User', 'owner@test.local', 'workspace_owner', 'EMP-1'),
        (2, 'Admin User', 'admin@test.local', 'admin', 'EMP-2'),
        (3, 'Clean Test Employee', 'clean@test.local', 'employee', 'EMP-3'),
        (4, 'Paid Employee', 'paid@test.local', 'employee', 'EMP-4'),
        (5, 'Manager Employee', 'mgr@test.local', 'manager', 'EMP-5'),
        (6, 'Direct Report', 'report@test.local', 'employee', 'EMP-6'),
        (7, 'Restrict Ref Employee', 'ledger@test.local', 'employee', 'EMP-7');
      UPDATE users SET reporting_manager_user_id = 5 WHERE id = 6;
      INSERT INTO user_permissions (user_id, permission_key, allowed) VALUES (3, 'candidates.view', true);
      INSERT INTO salary_structures (employee_id, annual_ctc) VALUES (4, 1200000);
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

  it("blocks self-delete, workspace_owner delete, and admin deleting another admin", async () => {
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

  it("blocks deletion when salary_structures (even CASCADE), direct reports, or RESTRICT FKs exist", async () => {
    const paid = await inspectEmployeeDeleteBlockers(client, {
      employeeId: 4,
      actorUserId: 1,
      actorRole: "workspace_owner",
    });
    expect(paid?.can_delete).toBe(false);
    expect(paid?.blockers.some((b) => b.key === "salary_structures" && b.count === 1)).toBe(true);

    const mgr = await inspectEmployeeDeleteBlockers(client, {
      employeeId: 5,
      actorUserId: 1,
      actorRole: "workspace_owner",
    });
    expect(mgr?.can_delete).toBe(false);
    expect(mgr?.blockers.some((b) => b.key === "users.reporting_manager_user_id" && b.count === 1)).toBe(true);

    const restrict = await inspectEmployeeDeleteBlockers(client, {
      employeeId: 7,
      actorUserId: 1,
      actorRole: "workspace_owner",
    });
    expect(restrict?.can_delete).toBe(false);
    expect(restrict?.blockers.some((b) => b.key.startsWith("custom_restrict_ledger") && b.count === 1)).toBe(true);
  });

  it("requires exact confirmEmail and deletes clean employee atomically with audit log", async () => {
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
    if (okRes.ok) {
      expect(okRes.deleted.email).toBe("clean@test.local");
      expect(okRes.warnings.some((w) => w.key === "user_permissions" && w.count === 1)).toBe(true);
    }

    const remaining = await db.query(`SELECT id FROM users WHERE id = 3`);
    expect(remaining.rows).toHaveLength(0);

    const audit = await db.query(
      `SELECT actor_user_id, action, metadata FROM app_audit_events WHERE action = 'hrms.employee.permanently_deleted'`,
    );
    expect(audit.rows).toHaveLength(1);
    expect(Number((audit.rows[0] as { actor_user_id: number }).actor_user_id)).toBe(1);
    expect((audit.rows[0] as { metadata: { deleted_email: string } }).metadata.deleted_email).toBe("clean@test.local");
  });

  it("wires permanent delete API route and modal into Employee Directory and Employee 360", () => {
    const route = read("app/api/hrms/employees/[id]/permanent/route.ts");
    expect(route).toContain("isPermanentDeleteAllowedRole");
    expect(route).toContain("inspectEmployeeDeleteBlockers");
    expect(route).toContain("executePermanentEmployeeDelete");
    expect(route).toContain("private, no-store");

    expect(read("app/(dashboard)/hrms/employees/page.tsx")).toContain("DeleteEmployeeModal");
    expect(read("app/(dashboard)/hrms/employees/[id]/page.tsx")).toContain("DeleteEmployeeModal");
    expect(read("app/api/hrms/employees/[id]/route.ts")).toContain("deactivateEmployee");
  });
});
