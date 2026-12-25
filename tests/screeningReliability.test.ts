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
    permissions: { "pipeline.view": true, "pipeline.manage": true } as Record<string, boolean>,
  },
}));

vi.mock("@/lib/db", () => ({
  query: async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  },
  pool: {
    query: async (sql: string, values?: unknown[]) => {
      const result = await state.db.query(sql, values);
      return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
    },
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
  requirePermission: async (perm: string) =>
    state.access.permissions[perm] === true
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

vi.mock("@/lib/screeningAudit", () => ({
  logScreeningAudit: async () => {},
}));

import { evaluateScreeningAnswers, redactScreeningPii } from "@/lib/screeningAi";
import { normalizeEvaluatorScoreTo100 } from "@/lib/screeningScoreNormalize";
import { GET as getPublicTest } from "@/app/api/screening-tests/[id]/public/route";
import { POST as submitTest } from "@/app/api/screening-tests/[id]/submit/route";
import { POST as resendByTestId } from "@/app/api/screening-tests/[id]/resend/route";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Screening Module Reliability", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE, role TEXT DEFAULT 'recruiter', access_scope TEXT DEFAULT 'own');
      CREATE TABLE jobs (id BIGSERIAL PRIMARY KEY, title TEXT, description TEXT, status TEXT DEFAULT 'Open', created_by_user_id BIGINT);
      CREATE TABLE job_team (job_id BIGINT, user_id BIGINT, role TEXT DEFAULT 'recruiter');
      CREATE TABLE candidates (id BIGSERIAL PRIMARY KEY, full_name TEXT, email TEXT);
      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY, job_id BIGINT, candidate_id BIGINT, stage TEXT DEFAULT 'Screening',
        status TEXT DEFAULT 'Screening', created_by_user_id BIGINT, assigned_recruiter_user_id BIGINT,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE screening_tests (
        id BIGSERIAL PRIMARY KEY, application_id BIGINT, candidate_id BIGINT, job_id BIGINT,
        created_by_user_id BIGINT, access_token TEXT, status TEXT DEFAULT 'pending',
        expires_at TIMESTAMPTZ, submitted_at TIMESTAMPTZ, score NUMERIC,
        feedback TEXT, strengths TEXT, weaknesses TEXT, quality_flag TEXT,
        ai_raw JSONB, evaluation_model TEXT, generation_model TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE screening_test_questions (
        id BIGSERIAL PRIMARY KEY, test_id BIGINT, question_type TEXT, question_text TEXT,
        sort_order INT, created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE screening_test_answers (
        id BIGSERIAL PRIMARY KEY, test_id BIGINT, question_id BIGINT, answer_text TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE screening_test_drafts (
        test_id BIGINT, device_id TEXT, answers_json JSONB, updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (test_id, device_id)
      );

      INSERT INTO users (id, email, role, access_scope) VALUES
        (2, 'r1@aasthix.test', 'recruiter', 'own'),
        (3, 'r2@aasthix.test', 'recruiter', 'own');
      INSERT INTO jobs (id, title, description, created_by_user_id) VALUES
        (10, 'Node Engineer', 'Build APIs', 2),
        (20, 'Data Lead', 'Build pipelines', 3);
      INSERT INTO candidates (id, full_name, email) VALUES
        (100, 'Priya Test', 'priya@example.com'),
        (200, 'Other Test', 'other@example.com');
      INSERT INTO applications (id, job_id, candidate_id, stage, created_by_user_id, assigned_recruiter_user_id) VALUES
        (1001, 10, 100, 'Screening', 2, 2),
        (1002, 20, 200, 'Screening', 3, 3);
      INSERT INTO screening_tests (id, application_id, candidate_id, job_id, created_by_user_id, access_token, status, expires_at) VALUES
        (1, 1001, 100, 10, 2, 'tok_own_123456', 'pending', NOW() + INTERVAL '2 hours'),
        (2, 1002, 200, 20, 3, 'tok_foreign_123', 'pending', NOW() + INTERVAL '2 hours');
      INSERT INTO screening_test_questions (id, test_id, question_type, question_text, sort_order) VALUES
        (11, 1, 'technical', 'Explain event loop', 1);
    `);
  });

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(() => {
    state.access.user_id = 2;
    state.access.permissions = { "pipeline.view": true, "pipeline.manage": true };
  });

  it("allowlists /test/ in middleware and sets Referrer-Policy: no-referrer in next.config", () => {
    expect(read("middleware.ts")).toMatch(/pathname\.startsWith\("\/test\/"\)/);
    const nextCfg = read("next.config.mjs");
    expect(nextCfg).toContain('"/test/:path*"');
    expect(nextCfg).toContain("no-referrer");
  });

  it("redacts emails, phones, and URLs in screening PII helper", () => {
    const out = redactScreeningPii("Call +91 9876543210 or mail foo@bar.com at https://secret.example.com/cv");
    expect(out).not.toContain("9876543210");
    expect(out).not.toContain("foo@bar.com");
    expect(out).not.toContain("secret.example.com");
  });

  it("guards null/empty inputs in normalizeEvaluatorScoreTo100", () => {
    expect(normalizeEvaluatorScoreTo100(null)).toBe(65);
    expect(normalizeEvaluatorScoreTo100("")).toBe(65);
    expect(normalizeEvaluatorScoreTo100("   ")).toBe(65);
    expect(normalizeEvaluatorScoreTo100(0)).toBe(0);
  });

  it("marks OpenAI-unavailable fallback cleanly without auto-failing candidates", async () => {
    const prevKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const ev = await evaluateScreeningAnswers({
        jobTitle: "Node Engineer",
        jobDescription: "APIs",
        skillsCsv: "Node.js",
        questions: [{ question_type: "technical", question_text: "Q1", answer_text: "My answer" }],
      });
      expect(ev.isFallback).toBe(true);
      expect(ev.score).toBeNull();
      expect(ev.model).toBe("fallback");

      const submitRes = await submitTest(
        new Request("http://localhost/api/screening-tests/1/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "10.1.0.5" },
          body: JSON.stringify({
            token: "tok_own_123456",
            answers: [{ question_id: 11, answer_text: "Single-threaded event loop handles async I/O." }],
          }),
        }),
        { params: { id: "1" } },
      );
      expect(submitRes.status).toBe(200);
      expect(submitRes.headers.get("Cache-Control")).toContain("no-store");
      const json = (await submitRes.json()) as { stage: string; manual_review_required: boolean };
      expect(json.stage).toBe("Screening");
      expect(json.manual_review_required).toBe(true);

      const appRow = await state.db.query(`SELECT stage FROM applications WHERE id = 1001`);
      expect(appRow.rows[0].stage).toBe("Screening");
    } finally {
      if (prevKey !== undefined) process.env.OPENAI_API_KEY = prevKey;
    }
  });

  it("rejects invalid IDs on public endpoint and blocks cross-user IDOR on resend", async () => {
    const badId = await getPublicTest(
      new Request("http://localhost/api/screening-tests/abc/public?token=tok", {
        headers: { "x-forwarded-for": "10.1.0.6" },
      }),
      { params: { id: "abc" } },
    );
    expect(badId.status).toBe(400);
    expect(badId.headers.get("Cache-Control")).toContain("no-store");

    const idor = await resendByTestId(
      new Request("http://localhost/api/screening-tests/2/resend", { method: "POST" }),
      { params: { id: "2" } },
    );
    expect(idor.status).toBe(404);
  });
});
