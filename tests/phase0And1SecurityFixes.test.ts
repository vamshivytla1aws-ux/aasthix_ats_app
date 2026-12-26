import { describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "fs";

const state = vi.hoisted(() => ({
  db: null as PGlite | null,
  access: null as null | {
    user_id: number;
    email: string;
    role: string;
    access_scope: "own" | "team" | "all";
    permissions: Record<string, boolean>;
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
vi.mock("@/lib/rbac", async (orig) => {
  const actual = await orig<typeof import("@/lib/rbac")>();
  return {
    ...actual,
    getAuthAccess: async () => state.access,
    requirePermission: async (key: string) =>
      state.access && state.access.permissions[key] === true
        ? { ok: true as const, access: state.access }
        : { ok: false as const, status: state.access ? (403 as const) : (401 as const), error: state.access ? "Forbidden" : "Unauthorized" },
  };
});

import { POST as semanticEval } from "@/app/api/semantic-evaluation/route";
import { POST as enhancedEval } from "@/app/api/enhanced-evaluation/route";
import { POST as createRole } from "@/app/api/admin/roles/route";
import { PATCH as patchGroup } from "@/app/api/admin/groups/route";
import { POST as createHrmsEmployee } from "@/app/api/hrms/employees/route";
import { saveOnboardingFiles } from "@/lib/onboarding";
import { GET as getChatUsers } from "@/app/api/chat/users/route";

describe("Phase 0 & 1 Security Regression Suite", () => {
  it("blocks unauthenticated calls to /api/semantic-evaluation and /api/enhanced-evaluation", async () => {
    state.access = null;
    const req1 = new Request("http://localhost/api/semantic-evaluation", {
      method: "POST",
      body: JSON.stringify({ jobDescription: "JD", candidateResume: "Res" }),
    });
    const req2 = new Request("http://localhost/api/enhanced-evaluation", {
      method: "POST",
      body: JSON.stringify({ jobDescription: "JD", candidateResume: "Res" }),
    });
    expect((await semanticEval(req1 as never)).status).toBe(401);
    expect((await enhancedEval(req2 as never)).status).toBe(401);
  });

  it("rejects unsafe onboarding upload extensions and spoofed PDF magic bytes", async () => {
    const htmlFile = new File(["<script>alert(1)</script>"], "evil.html", { type: "text/html" });
    await expect(saveOnboardingFiles({ packetId: 999999, filesByDoc: [{ docType: "gov_id", files: [htmlFile] }] })).rejects.toThrow(
      /Unsupported file type/
    );
    const spoofedPdf = new File(["NOT A PDF"], "fake.pdf", { type: "application/pdf" });
    await expect(saveOnboardingFiles({ packetId: 999999, filesByDoc: [{ docType: "gov_id", files: [spoofedPdf] }] })).rejects.toThrow(
      /do not match/
    );
  });

  it("blocks non-owner Admin/delegated privilege escalation via groups, roles, and HRMS employee create", async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY, full_name TEXT, email TEXT UNIQUE, role TEXT DEFAULT 'employee',
        access_scope TEXT DEFAULT 'own', is_active BOOLEAN DEFAULT TRUE, employment_status TEXT DEFAULT 'active',
        token_version INT DEFAULT 1, department TEXT, work_location TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      INSERT INTO users (full_name, email, role, access_scope) VALUES
        ('Owner', 'owner@aasthix.com', 'workspace_owner', 'all'),
        ('Admin', 'admin@aasthix.com', 'admin', 'all');
    `);
    await state.db.exec(readFileSync("migrations/0142_enterprise_org_and_rbac.sql", "utf8"));
    await state.db.exec(readFileSync("migrations/0145_consolidate_access_groups.sql", "utf8"));

    state.access = {
      user_id: 2,
      email: "admin@aasthix.com",
      role: "admin",
      access_scope: "all",
      permissions: {
        "access_control.manage": true,
        "employee_directory.manage": true,
        "chat.view": true,
        "candidates.view": true,
      },
    };

    // Cannot add self to leadership (workspace_owner) group
    const leadRes = await state.db.query<{ id: number }>(`SELECT id FROM user_groups WHERE slug = 'leadership' LIMIT 1`);
    const leadGroupId = Number(leadRes.rows[0].id);
    const escGroup = await patchGroup(
      new Request("http://localhost/api/admin/groups", {
        method: "PATCH",
        body: JSON.stringify({ group_id: leadGroupId, add_user_ids: [2] }),
      })
    );
    expect(escGroup.status).toBe(403);

    // Cannot create workspace_owner via HRMS employee create
    const escEmp = await createHrmsEmployee(
      new Request("http://localhost/api/hrms/employees", {
        method: "POST",
        body: JSON.stringify({ fullName: "Evil", email: "evil@aasthix.com", role: "workspace_owner" }),
      })
    );
    expect(escEmp.status).toBe(403);

    // Custom role strips permissions the caller does not hold (e.g. finance.restore)
    const roleRes = await createRole(
      new Request("http://localhost/api/admin/roles", {
        method: "POST",
        body: JSON.stringify({
          display_name: "Sneaky Role",
          permission_keys: ["candidates.view", "finance.restore", "access_control.manage"],
        }),
      })
    );
    expect(roleRes.status).toBe(201);
    const roleJson = await roleRes.json();
    expect(roleJson.role.custom_permissions).toEqual(["candidates.view"]);

    // Chat users properly excludes current user even if DB id comes back as string
    const chatRes = await getChatUsers(new Request("http://localhost/api/chat/users"));
    expect(chatRes.status).toBe(200);
    const chatJson = await chatRes.json();
    expect(chatJson.users.map((u: { email: string }) => u.email)).toEqual(["owner@aasthix.com"]);

    await state.db.close();
  }, 25_000);
});
