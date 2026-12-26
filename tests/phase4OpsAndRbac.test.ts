import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.fn();
const mockRequireAccessControlManager = vi.fn();

vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  pool: { query: (...args: unknown[]) => mockQuery(...args) },
}));

vi.mock("@/lib/admin/accessAuth", () => ({
  requireAccessControlManager: () => mockRequireAccessControlManager(),
  canDelegatedAdminAssignRole: (isOwner: boolean, role: string) =>
    isOwner || (role !== "workspace_owner" && role !== "admin"),
}));

vi.mock("@/lib/auditLog", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}));

import { buildDbSslConfig } from "@/scripts/lib/dbSsl.mjs";
import { getEffectivePermissions } from "@/lib/rbac";
import { verifyBackup } from "@/lib/phase4/service";
import { POST as createGroup } from "@/app/api/admin/groups/route";

describe("Phase 4 ops, SSL, backup verification, and custom RBAC deny rules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.DB_PITR_ENABLED;
    delete process.env.PG_BACKUP_LAST_VERIFIED_AT;
  });

  it("buildDbSslConfig validates certs by default and supports CA / explicit opt-out", () => {
    expect(buildDbSslConfig({ DB_SSL: "false" })).toBe(false);
    expect(buildDbSslConfig({ DB_SSL: "true" })).toEqual({ rejectUnauthorized: true });
    expect(buildDbSslConfig({ DB_SSL: "true", DB_SSL_REJECT_UNAUTHORIZED: "false" })).toEqual({
      rejectUnauthorized: false,
    });
    expect(buildDbSslConfig({ DB_SSL: "true", DB_SSL_CA: "LINE1\\nLINE2" })).toEqual({
      ca: "LINE1\nLINE2",
      rejectUnauthorized: true,
    });
  });

  it("getEffectivePermissions enforces custom role deny rules over grants and baselines", () => {
    const perms = getEffectivePermissions(
      "admin",
      new Map(),
      ["recruiting_team"],
      new Set(["analytics.view"]),
      new Set(["analytics.view", "vendors.manage"]),
    );
    expect(perms["analytics.view"]).toBe(false);
    expect(perms["vendors.manage"]).toBe(false);
    expect(perms["candidates.view"]).toBe(true);

    // Explicit user override still takes precedence over role deny.
    const overridden = getEffectivePermissions(
      "admin",
      new Map([["analytics.view", true]]),
      [],
      new Set(),
      new Set(["analytics.view"]),
    );
    expect(overridden["analytics.view"]).toBe(true);

    // Workspace owner is never locked out.
    const ownerPerms = getEffectivePermissions(
      "workspace_owner",
      new Map([["finance.view", false]]),
      [],
      new Set(),
      new Set(["finance.view", "settings.manage"]),
    );
    expect(ownerPerms["finance.view"]).toBe(true);
    expect(ownerPerms["settings.manage"]).toBe(true);
  });

  it("verifyBackup reports unverified without restore drill marker and ok with recent marker", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ "?column?": 1 }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ cnt: 146, latest_file: "0146_offer_sent_whatsapp_and_hot_fk_indexes.sql", latest_at: "2026-12-26T00:00:00.000Z" }],
        rowCount: 1,
      });

    const unverified = await verifyBackup();
    expect(unverified.db_reachable).toBe(true);
    expect(unverified.point_in_time_recovery).toBe(false);
    expect(unverified.snapshot_status).toBe("unverified");
    expect(unverified.migration_count).toBe(146);

    process.env.DB_PITR_ENABLED = "true";
    process.env.PG_BACKUP_LAST_VERIFIED_AT = new Date().toISOString();
    mockQuery
      .mockResolvedValueOnce({ rows: [{ "?column?": 1 }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ cnt: 146, latest_file: "0146_offer_sent_whatsapp_and_hot_fk_indexes.sql", latest_at: "2026-12-26T00:00:00.000Z" }],
        rowCount: 1,
      });

    const verified = await verifyBackup();
    expect(verified.point_in_time_recovery).toBe(true);
    expect(verified.snapshot_status).toBe("ok");

    mockQuery.mockRejectedValueOnce(new Error("connection refused"));
    const failed = await verifyBackup();
    expect(failed.db_reachable).toBe(false);
    expect(failed.snapshot_status).toBe("error");
  });

  it("POST /api/admin/groups allows active custom roles for owners and blocks privileged custom roles for non-owners", async () => {
    mockRequireAccessControlManager.mockResolvedValue({
      ok: true,
      isOwner: false,
      access: { user_id: 2, role: "hr", permissions: { "access_control.manage": true } },
    });
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ id: 10, is_active: true, granted_keys: ["finance.post"] }],
    });

    const blockedRes = await createGroup(
      new Request("http://localhost/api/admin/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Finance Ops", role_keys: ["finance_poster"] }),
      }),
    );
    expect(blockedRes.status).toBe(403);

    mockRequireAccessControlManager.mockResolvedValue({
      ok: true,
      isOwner: true,
      access: { user_id: 1, role: "workspace_owner", permissions: {} },
    });
    mockQuery
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 10, is_active: true, granted_keys: ["finance.post"] }],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 99, slug: "finance_ops", name: "Finance Ops" }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const okRes = await createGroup(
      new Request("http://localhost/api/admin/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Finance Ops", role_keys: ["finance_poster"] }),
      }),
    );
    expect(okRes.status).toBe(201);
  });
});
