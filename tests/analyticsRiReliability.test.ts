import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    user_id: 2,
    role: "recruiter",
    email: "r1@aasthix.test",
    access_scope: "own" as "own" | "team" | "all",
    permissions: {
      "jobs.view": true,
      "pipeline.view": true,
      "interviews.view": true,
      "analytics.view": true,
      "more_modules.view": true,
    } as Record<string, boolean>,
  },
}));

vi.mock("@/lib/db", () => ({
  query: async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  },
}));

vi.mock("@/lib/rbac", async (original) => ({
  ...(await original<typeof import("@/lib/rbac")>()),
  getAuthAccess: async () => state.access,
  requirePermission: async (perm: string) =>
    state.access.permissions[perm] === true
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

vi.mock("@/lib/featureFlags", () => ({
  INTELLIGENCE_V3_ENABLED: true,
}));

import { GET as getPipelineAnalytics } from "@/app/api/analytics/pipeline/route";
import { GET as getJobsAnalytics } from "@/app/api/analytics/jobs/route";
import { GET as getAppRisks } from "@/app/api/intelligence/application-risk/route";
import { executeAiTool } from "@/lib/recruitmentIntelligence/aiTools";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Analytics & Recruitment Intelligence Reliability", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (id BIGSERIAL PRIMARY KEY, email TEXT, full_name TEXT, role TEXT DEFAULT 'recruiter', access_scope TEXT DEFAULT 'own', is_active BOOLEAN DEFAULT TRUE);
      CREATE TABLE jobs (id BIGSERIAL PRIMARY KEY, title TEXT, company TEXT, location TEXT, status TEXT DEFAULT 'Open', created_by_user_id BIGINT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE job_team (job_id BIGINT, user_id BIGINT, role TEXT DEFAULT 'recruiter');
      CREATE TABLE vendors (id BIGSERIAL PRIMARY KEY, name TEXT, email TEXT, phone TEXT, website_url TEXT, notes TEXT, agreement_start_date DATE, agreement_end_date DATE, renewal_notice_days INT, created_by_user_id BIGINT);
      CREATE TABLE client_contacts (id BIGSERIAL PRIMARY KEY, client_id BIGINT, name TEXT, designation TEXT, email TEXT, phone TEXT);
      CREATE TABLE candidates (id BIGSERIAL PRIMARY KEY, full_name TEXT, email TEXT, phone TEXT, location TEXT, job_title TEXT, skills TEXT, notice_period TEXT, source TEXT, created_by_user_id BIGINT, updated_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE candidate_notes (id BIGSERIAL PRIMARY KEY, candidate_id BIGINT, note TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY, job_id BIGINT, candidate_id BIGINT, stage TEXT, status TEXT,
        source TEXT, interview_scheduled BOOLEAN DEFAULT FALSE, interview_datetime TIMESTAMPTZ,
        interview_substatus TEXT, interview_no_show BOOLEAN DEFAULT FALSE,
        created_by_user_id BIGINT, assigned_recruiter_user_id BIGINT,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE application_risk_insights (
        application_id BIGINT, risk_type TEXT, risk_score INT, confidence_band TEXT,
        reason_codes JSONB, model_version TEXT, generated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE screening_tests (
        id BIGSERIAL PRIMARY KEY, application_id BIGINT, candidate_id BIGINT, status TEXT,
        score NUMERIC, quality_flag TEXT, feedback TEXT, strengths TEXT, weaknesses TEXT,
        expires_at TIMESTAMPTZ, submitted_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW()
      );
      INSERT INTO users (id, email, full_name, role, access_scope) VALUES
        (2, 'r1@aasthix.test', 'Recruiter One', 'recruiter', 'own'),
        (3, 'r2@aasthix.test', 'Recruiter Two', 'recruiter', 'own');
      INSERT INTO vendors (id, name, created_by_user_id) VALUES (1, 'Acme Corp', 2);
      INSERT INTO client_contacts (client_id, name, designation, email, phone) VALUES
        (1, 'Kiran SPOC', 'VP Eng', 'kiran@acme.test', '+91 9876543210');
      INSERT INTO jobs (id, title, company, status, created_by_user_id) VALUES
        (10, 'Owned Role', 'Acme Corp', 'Open', 2),
        (20, 'Foreign Role', 'Other Corp', 'Open', 3);
      INSERT INTO candidates (id, full_name, email, phone, created_by_user_id) VALUES
        (100, 'Priya Shared', 'priya@secret.test', '+91 9999988888', 2);
      INSERT INTO candidate_notes (candidate_id, note) VALUES
        (100, 'Private salary call +91 9111122222 email secret@corp.test');
      INSERT INTO applications (id, job_id, candidate_id, stage, status, created_by_user_id, assigned_recruiter_user_id) VALUES
        (1001, 10, 100, 'Screening', 'Screening', 2, 2),
        (1002, 10, 100, 'Interview', 'Interview', 2, 2),
        (1003, 20, 100, 'Interview', 'Interview', 3, 3);
      INSERT INTO screening_tests (application_id, candidate_id, status, score, quality_flag, feedback) VALUES
        (1003, 100, 'submitted', 91, 'high-quality', 'Foreign job secret feedback');
      INSERT INTO application_risk_insights (application_id, risk_type, risk_score, confidence_band, reason_codes, model_version) VALUES
        (1001, 'stage_sla_breach_risk', 80, 'high', '[]'::jsonb, 'heuristic-v1'),
        (1003, 'stage_sla_breach_risk', 95, 'high', '[]'::jsonb, 'heuristic-v1');
    `);
  });

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(() => {
    state.access.user_id = 2;
    state.access.role = "recruiter";
    state.access.access_scope = "own";
    state.access.permissions = { "jobs.view": true, "pipeline.view": true, "interviews.view": true, "analytics.view": true };
  });

  it("enforces access_scope='own' on /api/analytics/pipeline and avoids negative job drop-offs", async () => {
    const pipeRes = await getPipelineAnalytics(new Request("http://localhost/api/analytics/pipeline"));
    expect(pipeRes.status).toBe(200);
    expect(pipeRes.headers.get("Cache-Control")).toContain("no-store");
    const pipeJson = (await pipeRes.json()) as { stage_counts: Record<string, number> };
    expect(pipeJson.stage_counts.Interview).toBe(1); // excludes foreign app 1003

    const jobsRes = await getJobsAnalytics(new Request("http://localhost/api/analytics/jobs"));
    expect(jobsRes.status).toBe(200);
    const jobsJson = (await jobsRes.json()) as { jobs: Array<{ dropoffs: Record<string, number> }> };
    expect(jobsJson.jobs).toHaveLength(1);
    for (const val of Object.values(jobsJson.jobs[0].dropoffs)) {
      expect(val).toBeGreaterThanOrEqual(0);
    }
  });

  it("prevents IDOR on /api/intelligence/application-risk and validates integer ID", async () => {
    const bad = await getAppRisks(new Request("http://localhost/api/intelligence/application-risk?application_id=1.5"));
    expect(bad.status).toBe(400);

    const foreign = await getAppRisks(new Request("http://localhost/api/intelligence/application-risk?application_id=1003"));
    expect(foreign.status).toBe(200);
    expect(foreign.headers.get("Cache-Control")).toContain("no-store");
    const json = (await foreign.json()) as { rows: unknown[] };
    expect(json.rows).toEqual([]);
  });

  it("never exposes SPOC email/phone, private candidate notes, or cross-job screening feedback in AI tools", async () => {
    const ctx = { db: state.db, access: state.access as any, surface: "private" as const, askedAt: new Date() };
    const clients = await executeAiTool("query_jobs_requisitions_clients", { view: "clients" }, ctx);
    const serializedClients = JSON.stringify(clients.rows);
    expect(serializedClients).not.toContain("kiran@acme.test");
    expect(serializedClients).not.toContain("9876543210");

    const cands = await executeAiTool("search_candidates_and_screening", { search: "Priya", include_notes: true }, ctx);
    const serializedCands = JSON.stringify(cands.rows);
    expect(serializedCands).not.toContain("9111122222");
    expect(serializedCands).not.toContain("secret@corp.test");
    expect(serializedCands).not.toContain("Foreign job secret feedback");
  });

  it("keeps aiAgent defense-in-depth redaction and signed future interview ETA check", () => {
    expect(read("lib/recruitmentIntelligence/aiAgent.ts")).toContain("redactToolPayload");
    expect(read("lib/phase3/intelligence.ts")).toContain("interviewMs - Date.now()");
  });
});
