import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  access: {
    user_id: 2,
    role: "admin",
    email: "admin@aasthix.test",
    access_scope: "all" as const,
    permissions: {
      "finance.view": true,
      "finance.manage": true,
      "finance.post": true,
      "finance.lock": true,
      "finance.restore": true,
    } as Record<string, boolean>,
  },
}));

vi.mock("@/lib/rbac", async (original) => ({
  ...(await original<typeof import("@/lib/rbac")>()),
  requireWorkspaceOwner: async () =>
    state.access.role === "workspace_owner"
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Workspace owner access required" },
  requirePermission: async (perm: string) =>
    state.access.permissions[perm] === true
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

import { GET as backupGet } from "@/app/api/finance/backup/route";
import { POST as restorePreview } from "@/app/api/finance/restore/preview/route";
import { POST as restoreApply } from "@/app/api/finance/restore/apply/route";
import { GET as documentsGet } from "@/app/api/finance/books/documents/route";
import { GET as analyticsGet } from "@/app/api/finance/analytics/route";
import { GET as workspaceGet } from "@/app/api/finance/workspace/route";
import { GET as partnersGet } from "@/app/api/finance/partners/route";
import { GET as partnerAccountsGet } from "@/app/api/finance/partner-accounts/route";
import { GET as transactionsGet } from "@/app/api/finance/transactions/route";
import { GET as batchesGet } from "@/app/api/finance/batches/route";
import { POST as importSnapshotPost } from "@/app/api/finance/import-snapshot/route";
import { paise } from "@/components/finance/BookControls";
import { canonicalJson } from "@/lib/finance/books";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Finance Hardening (Zero Data Changes)", () => {
  beforeEach(() => {
    state.access.role = "admin";
    state.access.permissions = {
      "finance.view": true,
      "finance.manage": true,
      "finance.post": true,
      "finance.lock": true,
      "finance.restore": true,
    };
  });

  it("blocks non-owner admin from backup and restore endpoints with private, no-store", async () => {
    const b = await backupGet();
    expect(b.status).toBe(403);
    expect(b.headers.get("Cache-Control")).toContain("private, no-store");
    expect(b.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const p = await restorePreview(new Request("http://localhost/api/finance/restore/preview", { method: "POST", body: "{}" }));
    expect(p.status).toBe(403);

    const a = await restoreApply(new Request("http://localhost/api/finance/restore/apply", { method: "POST", body: "{}" }));
    expect(a.status).toBe(403);
  });

  it("blocks employee role on all 7 legacy Finance routes", async () => {
    state.access.role = "employee";
    const responses = await Promise.all([
      analyticsGet(new Request("http://localhost/api/finance/analytics")),
      workspaceGet(),
      partnersGet(),
      partnerAccountsGet(new Request("http://localhost/api/finance/partner-accounts?partnerId=1")),
      transactionsGet(new Request("http://localhost/api/finance/transactions")),
      batchesGet(),
      importSnapshotPost(new Request("http://localhost/api/finance/import-snapshot", { method: "POST", body: "{}" })),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.headers.get("Cache-Control")).toContain("private, no-store");
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
  });

  it("rejects non-integer document ID cleanly with 400", async () => {
    const res = await documentsGet(new Request("http://localhost/api/finance/books/documents?id=abc"));
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toContain("private, no-store");
  });

  it("parses exact decimal-string rupees to paise without float drift", () => {
    expect(paise("19.99")).toBe(1999);
    expect(paise("100.1")).toBe(10010);
    expect(paise("0.00")).toBe(0);
    expect(paise("-250.55")).toBe(-25055);
    expect(paise("100000.05")).toBe(10000005);
    expect(() => paise("12.345")).toThrow();
  });

  it("keeps BigInt GST proration, CSV formula safety, and additive-only migration 0136", () => {
    expect(read("lib/finance/books.ts")).toContain("prorateHalfUp");
    expect(read("app/api/finance/partner-accounts/route.ts")).toContain("csvSafeCell");
    expect(read("app/api/finance/partner-accounts/route.ts")).toContain("parsePositiveInt");
    const migSqlOnly = read("migrations/0136_finance_indexes.sql").replace(/--.*$/gm, "");
    expect(migSqlOnly).not.toMatch(/\b(DELETE|UPDATE|TRUNCATE|DROP|ALTER TABLE)\b/i);
  });

  it("hashes idempotency payloads canonically regardless of key order", () => {
    expect(canonicalJson({ b: 2, a: { y: 1, x: 2 }, c: undefined })).toBe(
      canonicalJson({ a: { x: 2, y: 1 }, b: 2 }),
    );
    expect(read("components/finance/BookPanels.tsx")).not.toContain("window.confirm");
  });
});
