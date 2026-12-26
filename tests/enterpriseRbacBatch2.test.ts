import { readFileSync } from "fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthAccess } from "@/lib/rbac";

const state = vi.hoisted(() => ({ db: null as PGlite | null, access: null as AuthAccess | null }));
vi.mock("@/lib/db", () => {
  const query = async (sql: string, params?: unknown[]) => {
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  };
  return { query, pool: { connect: async () => ({ query, release() {} }) } };
});
vi.mock("@/lib/rbac", async (orig) => ({
  ...(await orig<typeof import("@/lib/rbac")>()),
  getAuthAccess: async () => state.access,
}));
vi.mock("@/lib/auditLog", () => ({ writeAuditLog: vi.fn(async () => {}) }));
vi.mock("@/lib/sendTransactionalEmail", () => ({
  sendTransactionalEmail: vi.fn(async () => ({ sent: true, provider: "resend", messageId: "inv-1" })),
}));

import { GET as listUsers, PATCH as patchUser } from "@/app/api/admin/users-permissions/route";
import { POST as bulkUsers } from "@/app/api/admin/users-permissions/bulk/route";
import { POST as bulkInvites } from "@/app/api/admin/invites/bulk/route";
import { GET as listOrg, POST as createOrg } from "@/app/api/admin/org/route";
import { GET as listGroups, POST as createGroup } from "@/app/api/admin/groups/route";

const owner: AuthAccess = { user_id: 1, email: "owner@aasthix.com", role: "workspace_owner", access_scope: "all", permissions: { "access_control.manage": true } };
const delegatedHr: AuthAccess = { user_id: 2, email: "hr@aasthix.com", role: "hr", access_scope: "all", permissions: { "access_control.manage": true } };
const normalUser: AuthAccess = { user_id: 3, email: "emp@aasthix.com", role: "employee", access_scope: "own", permissions: {} };

describe("Phase 1 Enterprise Access Control — Batch 2 (Delegated, Paginated & Bulk APIs)", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL DEFAULT 'employee', access_scope TEXT DEFAULT 'own',
        is_active BOOLEAN DEFAULT TRUE, deactivated_at TIMESTAMPTZ,
        token_version INT DEFAULT 1, temporary_password_expires_at TIMESTAMPTZ,
        department TEXT, work_location TEXT, reporting_manager_user_id BIGINT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE user_permissions (user_id BIGINT, permission_key TEXT, allowed BOOLEAN, updated_at TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY(user_id, permission_key));
      CREATE TABLE personal_access_tokens (id BIGSERIAL PRIMARY KEY, user_id BIGINT, token_hash TEXT);
      CREATE TABLE user_invites (
        id BIGSERIAL PRIMARY KEY, email TEXT, token_hash TEXT, role TEXT, access_scope TEXT,
        expires_at TIMESTAMPTZ, created_by_user_id BIGINT, permission_overrides JSONB DEFAULT '{}'::jsonb,
        accepted_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      INSERT INTO users (full_name, email, role, access_scope, department, work_location) VALUES
        ('Owner', 'owner@aasthix.com', 'workspace_owner', 'all', 'Executive', 'Hyderabad'),
        ('HR Delegated', 'hr@aasthix.com', 'hr', 'all', 'People Ops', 'Hyderabad'),
        ('Emp One', 'emp1@aasthix.com', 'employee', 'own', 'Engineering', 'Bengaluru'),
        ('Emp Two', 'emp2@aasthix.com', 'employee', 'own', 'Engineering', 'Bengaluru'),
        ('Admin User', 'admin@aasthix.com', 'admin', 'all', 'Executive', 'Hyderabad');
    `);
    await state.db.exec(readFileSync("migrations/0142_enterprise_org_and_rbac.sql", "utf8"));
  }, 25_000);

  afterAll(async () => {
    await state.db?.close();
  });

  it("supports server-side pagination, search, delegated access control, and escalation blocks", async () => {
    state.access = normalUser;
    expect((await listUsers(new Request("http://localhost/api/admin/users-permissions"))).status).toBe(403);

    state.access = delegatedHr;
    const pagedRes = await listUsers(new Request("http://localhost/api/admin/users-permissions?limit=2&offset=0&q=emp"));
    expect(pagedRes.status).toBe(200);
    const pagedBody = await pagedRes.json();
    expect(pagedBody.total).toBe(2);
    expect(pagedBody.users).toHaveLength(2);
    expect(pagedBody.migration_summary.total_users).toBe(5);

    // Delegated HR cannot promote someone to admin or modify owner/admin
    const escRes = await patchUser(new Request("http://localhost/api/admin/users-permissions", {
      method: "PATCH", body: JSON.stringify({ user_id: 3, role: "admin" }),
    }));
    expect(escRes.status).toBe(403);

    const modAdmin = await patchUser(new Request("http://localhost/api/admin/users-permissions", {
      method: "PATCH", body: JSON.stringify({ user_id: 5, role: "employee" }),
    }));
    expect(modAdmin.status).toBe(403);

    // Delegated HR CAN promote employee to interviewer
    const okRes = await patchUser(new Request("http://localhost/api/admin/users-permissions", {
      method: "PATCH", body: JSON.stringify({ user_id: 3, role: "interviewer" }),
    }));
    expect(okRes.status).toBe(200);
  });

  it("executes bulk actions safely while protecting owner and admin accounts", async () => {
    state.access = delegatedHr;
    const res = await bulkUsers(new Request("http://localhost/api/admin/users-permissions/bulk", {
      method: "POST",
      body: JSON.stringify({ user_ids: [1, 3, 4, 5], action: "set_scope", value: "team" }),
    }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.updated).toEqual([3, 4]);
    expect(data.skipped.map((s: { id: number }) => s.id).sort()).toEqual([1, 5]);
  });

  it("creates org units, groups, and bulk CSV invites cleanly", async () => {
    state.access = owner;
    const orgRes = await createOrg(new Request("http://localhost/api/admin/org", {
      method: "POST", body: JSON.stringify({ kind: "department", name: "Finance", code: "FIN" }),
    }));
    expect(orgRes.status).toBe(201);
    const orgList = await (await listOrg()).json();
    expect(orgList.departments.some((d: { name: string }) => d.name === "Finance")).toBe(true);

    const grpRes = await createGroup(new Request("http://localhost/api/admin/groups", {
      method: "POST", body: JSON.stringify({ name: "Campus Recruiters", role_keys: ["recruiter"] }),
    }));
    expect(grpRes.status).toBe(201);
    const grps = await (await listGroups()).json();
    expect(grps.groups.some((g: { name: string }) => g.name === "Campus Recruiters")).toBe(true);

    const invRes = await bulkInvites(new Request("http://localhost/api/admin/invites/bulk", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          { email: "new1@aasthix.com", role: "interviewer" },
          { email: "owner@aasthix.com", role: "employee" }, // already exists -> skipped
          { email: "new1@aasthix.com", role: "employee" }, // duplicate -> skipped
        ],
        send_emails: true,
      }),
    }));
    expect(invRes.status).toBe(201);
    const invBody = await invRes.json();
    expect(invBody.created_count).toBe(1);
    expect(invBody.results.filter((r: { status: string }) => r.status === "skipped")).toHaveLength(2);
  });
});
