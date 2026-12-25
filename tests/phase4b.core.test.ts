import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateOpaqueToken, hashOpaqueToken } from "@/lib/portalToken";

const ROOT = process.cwd();
function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 4B — Secure Portal Token Helper", () => {
  it("generates unique 48-char hex tokens and deterministic SHA-256 hashes", () => {
    const t1 = generateOpaqueToken();
    const t2 = generateOpaqueToken();
    expect(t1).toMatch(/^[a-f0-9]{48}$/);
    expect(t1).not.toBe(t2);
    expect(hashOpaqueToken(t1)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashOpaqueToken(t1)).toBe(hashOpaqueToken(` ${t1} `));
    expect(hashOpaqueToken(t1)).not.toBe(hashOpaqueToken(t2));
  });
});

describe("Phase 4B — Migration & Security Invariants", () => {
  it("ships idempotent migration 0122_phase4b_core.sql with all Phase 4B tables", () => {
    const sql = read("migrations/0122_phase4b_core.sql");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS client_portal_invites/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS client_portal_feedback/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS placement_fees/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS interview_booking_links/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS hrms_assets/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS hrms_reimbursements/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS talent_pools/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS jd_templates/i);
  });

  it("exposes public /client-portal/ and /schedule/ paths in middleware with noindex", () => {
    const mw = read("middleware.ts");
    expect(mw).toMatch(/\/client-portal\//);
    expect(mw).toMatch(/\/schedule\//);
    expect(mw).toMatch(/noindex, nofollow, noarchive/);
  });

  it("stores hashed tokens and omits candidate PII on public client portal API", () => {
    const portalCreate = read("app/api/clients/[id]/portal/route.ts");
    expect(portalCreate).toMatch(/hashOpaqueToken/);
    expect(portalCreate).toMatch(/vendors\.manage/);

    const portalPublic = read("app/api/client-portal/[token]/route.ts");
    expect(portalPublic).toMatch(/hashOpaqueToken/);
    expect(portalPublic).toMatch(/revoked_at IS NULL/);
    expect(portalPublic).not.toMatch(/c\.phone/);
    expect(portalPublic).not.toMatch(/c\.email/);
    expect(portalPublic).not.toMatch(/resume_blob/);
  });

  it("locks booking links atomically on candidate self-scheduling POST", () => {
    const sched = read("app/api/schedule/[token]/route.ts");
    expect(sched).toMatch(/FOR UPDATE/);
    expect(sched).toMatch(/WHERE id = \$1 AND status = 'open'/);
    expect(sched).toMatch(/hashOpaqueToken/);
  });

  it("scopes assets and reimbursements properly for self-only users", () => {
    const assets = read("app/api/hrms/assets/route.ts");
    expect(assets).toMatch(/assigned_to_user_id = \$1/);
    expect(assets).toMatch(/employee_directory\.manage/);

    const claims = read("app/api/hrms/reimbursements/route.ts");
    expect(claims).toMatch(/employee_id = \$1/);
    expect(claims).toMatch(/salary\.manage/);
    expect(claims).toMatch(/payroll\.approve/);
  });

  it("mounts Client Portal/Fees, Self-Schedule, Talent Pools, and JD Templates UI", () => {
    expect(read("app/(dashboard)/clients/[id]/page.tsx")).toMatch(/ClientPortalAndFeesPanel/);
    expect(read("app/(dashboard)/interviews/page.tsx")).toMatch(/InterviewDetailsModal/);
    expect(read("components/interviews/InterviewDetailsModal.tsx")).toMatch(/SelfSchedulePanel/);
    expect(read("app/(dashboard)/candidates/page.tsx")).toMatch(/\/api\/talent-pools/);
    expect(read("app/(dashboard)/candidates/page.tsx")).toMatch(/Talent pools/);
    expect(read("app/(dashboard)/jobs/page.tsx")).toMatch(/JdTemplatesModal/);
  });
});
