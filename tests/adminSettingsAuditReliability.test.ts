import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    user_id: 1,
    role: "workspace_owner",
    email: "owner@aasthix.test",
    access_scope: "all" as "own" | "team" | "all",
    permissions: {
      "audit.view": true,
      "settings.view": true,
      "access_control.manage": true,
    } as Record<string, boolean>,
  },
}));

vi.mock("@/lib/db", () => ({
  query: async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  },
  pool: {
    connect: async () => ({
      query: async (sql: string, values?: unknown[]) => {
        const result = await state.db.query(sql, values);
        return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
      },
      release: () => {},
    }),
  },
}));

vi.mock("@/lib/rbac", async (original) => ({
  ...(await original<typeof import("@/lib/rbac")>()),
  getAuthAccess: async () => state.access,
  requireWorkspaceOwner: async () =>
    state.access.role === "workspace_owner"
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Owner required" },
  requirePermission: async (perm: string) =>
    state.access.permissions[perm] === true
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

vi.mock("@/lib/auditLog", () => ({
  writeAuditLog: async () => {},
}));

import { GET as getAdminAudit } from "@/app/api/admin/audit-events/route";
import { GET as getDispositionAudit } from "@/app/api/audit/disposition-events/route";
import { PATCH as patchUserPerms } from "@/app/api/admin/users-permissions/route";
import { POST as createPat } from "@/app/api/settings/developer/tokens/route";
import { PATCH as patchPassword } from "@/app/api/settings/password/route";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Admin, Settings & Audit Reliability", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE, full_name TEXT,
        password_hash TEXT, role TEXT DEFAULT 'recruiter', access_scope TEXT DEFAULT 'own',
        is_active BOOLEAN DEFAULT TRUE, deactivated_at TIMESTAMPTZ,
        token_version INT DEFAULT 1, temporary_password_expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE user_permissions (
        user_id BIGINT, permission_key TEXT, allowed BOOLEAN, updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (user_id, permission_key)
      );
      CREATE TABLE personal_access_tokens (
        id BIGSERIAL PRIMARY KEY, user_id BIGINT, name TEXT, token_hash TEXT UNIQUE,
        expires_at TIMESTAMPTZ, last_used_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      INSERT INTO users (id, email, full_name, password_hash, role, access_scope, token_version) VALUES
        (1, 'owner@aasthix.test', 'Owner', NULL, 'workspace_owner', 'all', 1),
        (2, 'legacy-owner@aasthix.test', 'Legacy Owner', NULL, 'owner', 'all', 1),
        (3, 'recruiter@aasthix.test', 'Recruiter', NULL, 'recruiter', 'own', 1);
      INSERT INTO personal_access_tokens (user_id, name, token_hash, expires_at) VALUES
        (3, 'CLI token', 'hash_abc', NOW() + INTERVAL '30 days');
    `);
  });

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(() => {
    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.permissions = { "audit.view": true, "settings.view": true, "access_control.manage": true };
  });

  it("enforces audit.view on admin and disposition audit routes", async () => {
    state.access.role = "admin";
    state.access.permissions = { "jobs.view": true, "audit.view": false };

    const adminAudit = await getAdminAudit(new Request("http://localhost/api/admin/audit-events"));
    expect(adminAudit.status).toBe(403);
    expect(adminAudit.headers.get("Cache-Control")).toContain("no-store");

    const dispAudit = await getDispositionAudit(new Request("http://localhost/api/audit/disposition-events"));
    expect(dispAudit.status).toBe(403);
    expect(dispAudit.headers.get("Cache-Control")).toContain("no-store");
  });

  it("blocks demoting/deactivating legacy 'owner' role and revokes token_version + PATs on role change", async () => {
    const demoteOwner = await patchUserPerms(
      new Request("http://localhost/api/admin/users-permissions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: 2, role: "recruiter" }),
      }),
    );
    expect(demoteOwner.status).toBe(409);

    const deactivateOwner = await patchUserPerms(
      new Request("http://localhost/api/admin/users-permissions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: 2, is_active: false }),
      }),
    );
    expect(deactivateOwner.status).toBe(409);

    const changeRecruiter = await patchUserPerms(
      new Request("http://localhost/api/admin/users-permissions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: 3, role: "user" }),
      }),
    );
    expect(changeRecruiter.status).toBe(200);
    expect(changeRecruiter.headers.get("Cache-Control")).toContain("no-store");

    const u = await state.db.query(`SELECT token_version FROM users WHERE id = 3`);
    expect(Number(u.rows[0].token_version)).toBe(2);
    const pats = await state.db.query(`SELECT COUNT(*)::int AS cnt FROM personal_access_tokens WHERE user_id = 3`);
    expect(Number(pats.rows[0].cnt)).toBe(0);
  });

  it("returns private, no-store on PAT creation and refuses password change when password_hash is null", async () => {
    state.access.permissions = { ...state.access.permissions, "settings.manage": true };
    const patRes = await createPat(
      new Request("http://localhost/api/settings/developer/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "My token" }),
      }),
    );
    expect(patRes.status).toBe(200);
    expect(patRes.headers.get("Cache-Control")).toContain("private, no-store");

    const pwRes = await patchPassword(
      new Request("http://localhost/api/settings/password", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current_password: "anything", new_password: "NewPassword123!" }),
      }),
    );
    expect(pwRes.status).toBe(409);
    expect(pwRes.headers.get("Cache-Control")).toContain("private, no-store");
  });

  it("locks accept-invite with FOR UPDATE, validates INVITE_ROLES, and protects webhook secret rotation", () => {
    const accept = read("app/api/auth/accept-invite/route.ts");
    expect(accept).toContain("FOR UPDATE");
    expect(accept).toContain("INVITE_ROLES");

    const invites = read("app/api/admin/invites/route.ts");
    expect(invites).toContain("Revoked invites cannot be extended");

    const webhook = read("app/api/webhooks/rotate-secret/route.ts");
    expect(webhook).toContain("requireWorkspaceOwner");
    expect(webhook).toContain("private, no-store");
  });
});
