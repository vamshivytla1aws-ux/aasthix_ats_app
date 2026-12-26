import { readFileSync } from "fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  db: null as PGlite | null,
  actor: {
    user_id: 1,
    email: "owner@aasthix.com",
    role: "workspace_owner",
    access_scope: "all" as "own" | "team" | "all",
    permissions: {} as Record<string, boolean>,
  },
}));

vi.mock("@/lib/db", () => {
  const query = async (sql: string, params?: unknown[]) => {
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  };
  return { query, pool: { connect: async () => ({ query, release() {} }) } };
});
vi.mock("@/lib/auditLog", () => ({ writeAuditLog: vi.fn(async () => {}) }));
vi.mock("@/lib/authServer", () => ({
  requireAuthUser: async () => ({ user_id: state.actor.user_id, email: state.actor.email, token_version: 1 }),
}));

import { BOARD_PERMISSION_KEYS, baselineForRole, getEffectivePermissions } from "@/lib/rbac";
import { assertCanDeleteWorkspace } from "@/lib/admin/accessAuth";
import { DASHBOARD_MORE_NAV, isNavItemVisible } from "@/lib/dashboardNavConfig";
import { GET as getUsersPermissions } from "@/app/api/admin/users-permissions/route";
import { GET as getGroupMembers } from "@/app/api/admin/groups/[id]/members/route";
import { PATCH as patchGroup } from "@/app/api/admin/groups/route";

describe("Consolidated Access Control (4 canonical groups)", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT,
        email TEXT UNIQUE,
        role TEXT DEFAULT 'user',
        access_scope TEXT DEFAULT 'own',
        is_active BOOLEAN DEFAULT TRUE,
        employment_status TEXT DEFAULT 'active',
        token_version INT DEFAULT 1,
        deactivated_at TIMESTAMPTZ,
        temporary_password_expires_at TIMESTAMPTZ,
        department TEXT,
        work_location TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE user_permissions (
        user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
        permission_key TEXT,
        allowed BOOLEAN,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (user_id, permission_key)
      );
      CREATE TABLE personal_access_tokens (id BIGSERIAL PRIMARY KEY, user_id BIGINT);
      INSERT INTO users (full_name, email, role, access_scope) VALUES
        ('Owner One', 'owner@aasthix.com', 'workspace_owner', 'all'),
        ('Admin One', 'admin@aasthix.com', 'admin', 'all'),
        ('Recruiter One', 'recruiter@aasthix.com', 'recruiter', 'own'),
        ('Employee One', 'employee@aasthix.com', 'employee', 'own');
    `);
    const sql142 = readFileSync("migrations/0142_enterprise_org_and_rbac.sql", "utf8");
    const sql145 = readFileSync("migrations/0145_consolidate_access_groups.sql", "utf8");
    await state.db.exec(sql142);
    await state.db.exec(sql145);
    // Apply 0145 a second time to verify full idempotency
    await state.db.exec(sql145);
  }, 25_000);

  afterAll(async () => {
    await state.db?.close();
  });

  it("seeds the 4 canonical groups idempotently and separates Admins from Workspace Owners", async () => {
    const groups = await state.db!.query<{ slug: string; name: string; role_key: string }>(`
      SELECT g.slug, g.name, gr.role_key
      FROM user_groups g
      JOIN user_group_roles gr ON gr.group_id = g.id
      WHERE g.slug IN ('all_employees', 'recruiting_team', 'admins', 'leadership')
      ORDER BY g.slug ASC
    `);
    expect(groups.rows).toEqual([
      { slug: "admins", name: "Admins", role_key: "admin" },
      { slug: "all_employees", name: "Employees", role_key: "employee" },
      { slug: "leadership", name: "Workspace Owners", role_key: "workspace_owner" },
      { slug: "recruiting_team", name: "Recruiters", role_key: "recruiter" },
    ]);

    const leadershipEmails = await state.db!.query<{ email: string }>(`
      SELECT u.email FROM user_group_members gm
      JOIN user_groups g ON g.id = gm.group_id
      JOIN users u ON u.id = gm.user_id
      WHERE g.slug = 'leadership'
    `);
    expect(leadershipEmails.rows.map((r) => r.email)).toEqual(["owner@aasthix.com"]);

    const adminEmails = await state.db!.query<{ email: string }>(`
      SELECT u.email FROM user_group_members gm
      JOIN user_groups g ON g.id = gm.group_id
      JOIN users u ON u.id = gm.user_id
      WHERE g.slug = 'admins'
    `);
    expect(adminEmails.rows.map((r) => r.email)).toEqual(["admin@aasthix.com"]);
  });

  it("enforces exact permission boundaries for Employee, Recruiter, Admin, and Workspace Owner", () => {
    const emp = getEffectivePermissions("employee", new Map());
    expect(emp["employee_directory.view_self"]).toBe(true);
    expect(emp["documents.view_self"]).toBe(true);
    expect(emp["salary.view"]).toBe(true);
    expect(emp["leave.view_self"]).toBe(true);
    expect(emp["candidates.view"]).toBe(false);
    expect(emp["jobs.view"]).toBe(false);
    expect(emp["vendors.view"]).toBe(false);
    expect(emp["finance.view"]).toBe(false);
    expect(emp["more_modules.view"]).toBe(false);
    expect(emp["employee_directory.view_all"]).toBe(false);
    expect(emp["payroll.run"]).toBe(false);

    const rec = getEffectivePermissions("recruiter", new Map(), ["recruiter", "hr"]);
    // Core recruiting + self-service HRMS allowed
    expect(rec["candidates.view"]).toBe(true);
    expect(rec["candidates.manage"]).toBe(true);
    expect(rec["jobs.view"]).toBe(true);
    expect(rec["pipeline.manage"]).toBe(true);
    expect(rec["interviews.manage"]).toBe(true);
    expect(rec["employee_directory.view_self"]).toBe(true);
    expect(rec["documents.view_self"]).toBe(true);
    expect(rec["salary.view"]).toBe(true);
    expect(rec["alerts.view"]).toBe(true);
    // Clients, Finance, More modules, Analytics, Audit, Settings, Admin, HRMS Admin blocked
    expect(rec["vendors.view"]).toBe(false);
    expect(rec["vendors.manage"]).toBe(false);
    expect(rec["finance.view"]).toBe(false);
    expect(rec["finance.manage"]).toBe(false);
    expect(rec["more_modules.view"]).toBe(false);
    expect(rec["analytics.view"]).toBe(false);
    expect(rec["audit.view"]).toBe(false);
    expect(rec["settings.view"]).toBe(false);
    expect(rec["access_control.manage"]).toBe(false);
    expect(rec["employee_directory.view_all"]).toBe(false);
    expect(rec["payroll.run"]).toBe(false);
    expect(rec["salary.manage"]).toBe(false);
    // ZERO items visible in More ▾ dropdown for Recruiters
    expect(DASHBOARD_MORE_NAV.filter((item) => isNavItemVisible(item, "recruiter", rec))).toEqual([]);

    // Explicit deny still wins
    const recDenied = getEffectivePermissions("recruiter", new Map([["candidates.manage", false]]));
    expect(recDenied["candidates.manage"]).toBe(false);

    // Admin has complete board access, EXCEPT workspace deletion & owner-only finance.restore
    const adm = baselineForRole("admin");
    for (const k of BOARD_PERMISSION_KEYS) {
      if (k === "finance.restore") {
        expect(adm[k]).toBe(false);
      } else {
        expect(adm[k]).toBe(true);
      }
    }
    expect(assertCanDeleteWorkspace("admin").allowed).toBe(false);
    expect(assertCanDeleteWorkspace("recruiter").allowed).toBe(false);
    expect(assertCanDeleteWorkspace("employee").allowed).toBe(false);
    expect(assertCanDeleteWorkspace("workspace_owner").allowed).toBe(true);
  });

  it("includes group-inherited permissions in GET /api/admin/users-permissions and supports member management", async () => {
    state.actor = { user_id: 1, email: "owner@aasthix.com", role: "workspace_owner", access_scope: "all", permissions: {} };

    const recGroupRes = await state.db!.query<{ id: number }>(`SELECT id FROM user_groups WHERE slug = 'recruiting_team' LIMIT 1`);
    const recGroupId = Number(recGroupRes.rows[0].id);

    // Verify member list & available users endpoint
    const memRes = await getGroupMembers(
      new Request(`http://localhost/api/admin/groups/${recGroupId}/members`),
      { params: { id: String(recGroupId) } }
    );
    expect(memRes.status).toBe(200);
    const memData = await memRes.json();
    expect(memData.members.map((m: { email: string }) => m.email)).toContain("recruiter@aasthix.com");
    expect(memData.available_users.map((u: { email: string }) => u.email)).toContain("employee@aasthix.com");

    // Add Employee One (id 4) to recruiting_team and verify users-permissions reflects group source
    const patchRes = await patchGroup(
      new Request("http://localhost/api/admin/groups", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ group_id: recGroupId, add_user_ids: [4] }),
      })
    );
    expect(patchRes.status).toBe(200);

    const listRes = await getUsersPermissions(new Request("http://localhost/api/admin/users-permissions?q=employee@aasthix.com"));
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    const empRow = listData.users[0];
    expect(empRow.permissions["candidates.view"]).toBe(true);
    expect(empRow.permission_sources["candidates.view"]).toBe("group");
  });
});
