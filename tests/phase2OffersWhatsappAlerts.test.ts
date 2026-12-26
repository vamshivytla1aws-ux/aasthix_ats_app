import { readFileSync } from "fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, vi } from "vitest";
import type { AuthAccess } from "@/lib/rbac";

const state = vi.hoisted(() => ({
  db: null as PGlite | null,
  access: null as AuthAccess | null,
}));

vi.mock("@/lib/db", () => {
  const query = async (sql: string, params?: unknown[]) => {
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  };
  return { query, pool: { connect: async () => ({ query, release() {} }) } };
});
vi.mock("@/lib/rbac", () => ({
  requirePermission: async (key: string) =>
    state.access?.permissions[key]
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));
vi.mock("@/lib/auditLog", () => ({ writeAuditLog: vi.fn(async () => {}) }));

import { computeEndDateIso } from "@/lib/offers/templates";
import { buildDefaultBreakupForCtc, computeOfferBreakupTotals } from "@/lib/offers/ctcBreakup";
import { GET as downloadCertificatePdf } from "@/app/api/offers/[id]/certificate/route";

describe("Phase 2 — Offers, WhatsApp, Alerts & Hot FK Indexes", () => {
  it("clamps month-end overflow in computeEndDateIso", () => {
    expect(computeEndDateIso("2026-01-31", 1)).toBe("2026-02-27");
    expect(computeEndDateIso("2026-01-01", 3)).toBe("2026-03-31");
    expect(computeEndDateIso("2027-01-01", 6)).toBe("2027-06-30");
  });

  it("smooths New Regime TDS above ₹12L with no cliff and never produces negative monthly other allowance", () => {
    const at12 = buildDefaultBreakupForCtc(1_200_000);
    const at13 = buildDefaultBreakupForCtc(1_300_000);
    expect(at12.tds).toBe(0);
    expect(at13.tds).toBeGreaterThan(0);
    expect(at13.tds).toBeLessThan(15_000); // marginal relief prevents ~97k cliff!

    const exact18 = buildDefaultBreakupForCtc(1_800_000);
    expect(exact18.tds).toBe(144_200); // reference breakup preserved identically

    const zeroOther = computeOfferBreakupTotals(
      { basic: 100001, hra: 100001, special: 100001, conveyance: 100001, employerPf: 100001, other: 0 },
      500005
    );
    const otherRow = zeroOther.incomeRows.find((r) => r.label === "Other Allowance");
    expect((otherRow?.monthly ?? 0)).toBeGreaterThanOrEqual(0);
  });

  it("applies migration 0146 idempotently, seeds offer_sent template, and blocks certificate for unsigned internships", async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE, full_name TEXT, role TEXT DEFAULT 'recruiter', access_scope TEXT DEFAULT 'all');
      CREATE TABLE candidates (id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, email TEXT, phone TEXT, created_by_user_id BIGINT);
      CREATE TABLE jobs (id BIGSERIAL PRIMARY KEY, title TEXT NOT NULL, company TEXT, location TEXT, employment_type TEXT DEFAULT 'Full Time', created_by_user_id BIGINT);
      CREATE TABLE job_team (job_id BIGINT, user_id BIGINT, role TEXT DEFAULT 'recruiter');
      CREATE TABLE applications (id BIGSERIAL PRIMARY KEY, candidate_id BIGINT, job_id BIGINT, stage TEXT DEFAULT 'Selected', created_by_user_id BIGINT, assigned_recruiter_user_id BIGINT);
      CREATE TABLE alerts (
        id BIGSERIAL PRIMARY KEY, user_id BIGINT, application_id BIGINT, type TEXT, message TEXT,
        status TEXT DEFAULT 'unread', read_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (user_id, application_id, type)
      );
      INSERT INTO users (email, full_name, role, access_scope) VALUES ('admin@aasthix.com', 'Admin', 'admin', 'all');
      INSERT INTO candidates (full_name, email, created_by_user_id) VALUES ('Intern One', 'intern@example.test', 1);
      INSERT INTO jobs (title, company, location, created_by_user_id) VALUES ('SWE Intern', 'AASTHIX', 'Remote', 1);
      INSERT INTO applications (candidate_id, job_id, stage, created_by_user_id, assigned_recruiter_user_id) VALUES (1, 1, 'Selected', 1, 1);
    `);
    await state.db.exec(readFileSync("migrations/0140_whatsapp_cloud_api.sql", "utf8"));
    await state.db.exec(readFileSync("migrations/0141_offer_management_and_esign.sql", "utf8"));
    await state.db.exec(readFileSync("migrations/0143_offer_letter_brand_and_breakup.sql", "utf8"));
    await state.db.exec(readFileSync("migrations/0144_internship_offer_letters.sql", "utf8"));
    const sql146 = readFileSync("migrations/0146_offer_sent_whatsapp_and_hot_fk_indexes.sql", "utf8");
    await state.db.exec(sql146);
    await state.db.exec(sql146);

    const tpl = await state.db.query<{ key: string; variables_count: number }>(
      `SELECT key, variables_count FROM whatsapp_templates WHERE key = 'offer_sent'`
    );
    expect(tpl.rows).toEqual([{ key: "offer_sent", variables_count: 3 }]);

    const idxCheck = await state.db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_alerts_application_id', 'idx_offers_job_id') ORDER BY indexname ASC`
    );
    expect(idxCheck.rows.map((r) => r.indexname)).toEqual(["idx_alerts_application_id", "idx_offers_job_id"]);

    // Unsigned (draft) internship cannot download official certificate
    await state.db.query(
      `INSERT INTO offers (application_id, candidate_id, job_id, offer_kind, duration_months, designation, ctc_annual, status, created_by_user_id)
       VALUES (1, 1, 1, 'internship', 6, 'SWE Intern', 0, 'draft', 1)`
    );
    state.access = { user_id: 1, email: "admin@aasthix.com", role: "admin", access_scope: "all", permissions: { "pipeline.view": true } };
    const certDraft = await downloadCertificatePdf(
      new Request("http://localhost/api/offers/1/certificate"),
      { params: { id: "1" } }
    );
    expect(certDraft.status).toBe(409);

    await state.db.close();
  }, 25_000);
});
