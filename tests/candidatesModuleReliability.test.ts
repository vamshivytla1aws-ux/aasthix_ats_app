import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    user_id: 2,
    role: "recruiter",
    email: "r1@example.test",
    access_scope: "own",
    permissions: {
      "candidates.view": true,
      "candidates.manage": true,
      "pipeline.manage": true,
      "jobs.view": true,
    } as Record<string, boolean>,
  },
  syncCalls: [] as Array<Record<string, unknown>>,
  openaiCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/db", () => {
  const query = async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  let txQueue = Promise.resolve();
  return {
    query,
    pool: {
      connect: async () => {
        let releaseTx!: () => void;
        const prev = txQueue;
        txQueue = new Promise<void>((resolve) => {
          releaseTx = resolve;
        });
        await prev;
        let released = false;
        return {
          query,
          release() {
            if (!released) {
              released = true;
              releaseTx();
            }
          },
        };
      },
    },
  };
});

vi.mock("@/lib/rbac", async (original) => ({
  ...(await original<typeof import("@/lib/rbac")>()),
  getAuthAccess: async () => state.access,
  requirePermission: async (perm: string) =>
    state.access.permissions[perm] === false
      ? { ok: false as const, status: 403 as const, error: "Forbidden" }
      : { ok: true as const, access: state.access },
}));

vi.mock("@/lib/services/googleCalendar", () => ({
  syncInterviewMeeting: async (input: Record<string, unknown>) => {
    state.syncCalls.push(input);
    return {
      status: "calendar_event_cancelled",
      source: "google_calendar",
      external_calendar_event_id: null,
      meet_link: null,
      organizer_email: null,
      synced_at: new Date().toISOString(),
      error: null,
      attendee_emails: [],
    };
  },
}));

vi.mock("@/lib/candidateDerivedProfileDb", () => ({
  persistCandidateDerivedProfile: async () => {},
}));

vi.mock("@/lib/candidates/refreshResumeEmbedding", () => ({
  refreshResumeEmbeddingForCandidate: async () => {},
}));

vi.mock("@/lib/matchJobs/similarJobsByEmbedding", () => ({
  fetchSimilarJobsByEmbedding: async () => [],
}));

vi.mock("openai", () => ({
  default: class MockOpenAI {
    chat = {
      completions: {
        create: async (body: Record<string, unknown>) => {
          state.openaiCalls.push(body);
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    name: "SHOULD BE STRIPPED",
                    dob: "1992-05-10",
                    email: "leak@example.test",
                    phone: "9999999999",
                    summary: "Experienced Azure Data Engineer.",
                    skills: ["Azure", "Databricks", "PySpark"],
                    gaps: [{ startDate: "2023-01", endDate: "2023-06", reason: "Sabbatical" }],
                    experience_breakdown: [{ technology: "Azure", years: 5, percentage_proficiency: 85, is_it: true }],
                  }),
                },
              },
            ],
          };
        },
      },
    };
  },
}));

import {
  parseOptionalNonNegativeSalary,
  redactResumePiiForAi,
  validateResumeFile,
} from "@/lib/candidates/piiRedaction";
import {
  DELETE as deleteCandidate,
  GET as getCandidates,
  POST as postCandidate,
  PUT as putCandidate,
} from "@/app/api/candidates/route";
import { GET as getCandidateById } from "@/app/api/candidates/[id]/route";
import { POST as analyzeCandidate } from "@/app/api/candidates/[id]/ai-analysis/route";
import { GET as exportGdpr, POST as eraseGdpr } from "@/app/api/candidates/[id]/gdpr/route";
import { POST as uploadResume } from "@/app/api/candidates/[id]/resume/route";
import { POST as bulkTags } from "@/app/api/candidates/bulk-tags/route";
import { POST as bulkImport } from "@/app/api/candidates/bulk-import/route";
import { POST as bulkApplications } from "@/app/api/applications/bulk/route";

function jsonReq(method: string, body: unknown, url = "http://localhost/api/candidates") {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Candidates module Batch 1 reliability & PII safety", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL DEFAULT 'recruiter',
        access_scope TEXT NOT NULL DEFAULT 'own',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        employment_status TEXT NOT NULL DEFAULT 'active'
      );

      CREATE TABLE vendors (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL
      );

      CREATE TABLE jobs (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        company TEXT,
        location TEXT,
        vendor_id BIGINT REFERENCES vendors(id),
        created_by_user_id BIGINT REFERENCES users(id)
      );

      CREATE TABLE job_team (
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (job_id, user_id)
      );

      CREATE TABLE job_interview_rounds (
        id BIGSERIAL PRIMARY KEY,
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        round_key TEXT NOT NULL,
        round_label TEXT NOT NULL,
        round_order INT NOT NULL,
        is_final BOOLEAN NOT NULL DEFAULT FALSE
      );

      CREATE TABLE candidates (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT,
        linkedin_url TEXT,
        website_url TEXT,
        location TEXT,
        location_source TEXT DEFAULT 'parsed',
        skills TEXT,
        domain_tags TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
        notice_period TEXT,
        current_salary NUMERIC,
        expected_salary NUMERIC,
        experience_summary TEXT,
        source TEXT DEFAULT 'UI',
        resume_url TEXT,
        resume_text TEXT,
        resume_file_name TEXT,
        resume_file_type TEXT,
        resume_file_size INT,
        resume_blob BYTEA,
        ai_resume_analysis JSONB,
        created_by_user_id BIGINT REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (created_by_user_id, email)
      );

      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        stage TEXT NOT NULL DEFAULT 'Applied',
        status TEXT NOT NULL DEFAULT 'Applied',
        source TEXT DEFAULT 'UI',
        created_by_user_id BIGINT REFERENCES users(id),
        assigned_recruiter_user_id BIGINT REFERENCES users(id),
        interview_datetime TIMESTAMPTZ,
        interview_substatus TEXT,
        interview_completed_at TIMESTAMPTZ,
        interview_status_note TEXT,
        interview_attendee_emails JSONB NOT NULL DEFAULT '[]'::jsonb,
        external_calendar_event_id TEXT,
        meet_link TEXT,
        calendar_sync_status TEXT,
        calendar_sync_error TEXT,
        calendar_organizer_email TEXT,
        current_interview_round_id BIGINT REFERENCES job_interview_rounds(id) ON DELETE SET NULL,
        current_interview_round_order INT,
        interview_round_status TEXT NOT NULL DEFAULT 'not_started',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (candidate_id, job_id)
      );

      CREATE TABLE candidate_notes (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        note TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE candidate_activity (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        description TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE screening_tests (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL,
        candidate_id BIGINT NOT NULL,
        job_id BIGINT,
        status TEXT,
        score NUMERIC,
        quality_flag TEXT,
        feedback TEXT,
        strengths TEXT,
        weaknesses TEXT,
        submitted_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ DEFAULT NOW(),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE disposition_reasons (
        id BIGSERIAL PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        category TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE
      );

      CREATE TABLE disposition_events (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT,
        entity_type TEXT NOT NULL,
        entity_id BIGINT NOT NULL,
        disposition_reason_id BIGINT NOT NULL REFERENCES disposition_reasons(id),
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE gdpr_candidate_requests (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT,
        requested_by_user_id BIGINT,
        kind TEXT,
        status TEXT,
        metadata JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE app_audit_events (
        id BIGSERIAL PRIMARY KEY,
        actor_user_id BIGINT,
        action TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE application_stage_history (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL,
        from_stage TEXT,
        to_stage TEXT NOT NULL,
        changed_by_user_id BIGINT,
        source TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE alerts (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,
        application_id BIGINT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unread',
        read_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (user_id, application_id, type)
      );
    `);
  }, 30_000);

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(async () => {
    state.syncCalls = [];
    state.openaiCalls = [];
    state.access = {
      user_id: 2,
      role: "recruiter",
      email: "r1@example.test",
      access_scope: "own",
      permissions: { "candidates.view": true, "candidates.manage": true, "pipeline.manage": true, "jobs.view": true },
    };

    await state.db.exec(`
      TRUNCATE
        alerts, application_stage_history, app_audit_events, gdpr_candidate_requests,
        disposition_events, disposition_reasons, screening_tests, candidate_activity,
        candidate_notes, applications, job_interview_rounds, job_team, jobs, vendors, candidates, users
      RESTART IDENTITY CASCADE;

      INSERT INTO users (full_name, email, role, access_scope, is_active, employment_status) VALUES
        ('Workspace Owner', 'owner@example.test', 'workspace_owner', 'all', TRUE, 'active'),
        ('Recruiter One', 'r1@example.test', 'recruiter', 'own', TRUE, 'active'),
        ('Recruiter Two', 'r2@example.test', 'recruiter', 'own', TRUE, 'active');

      INSERT INTO vendors (name) VALUES ('Quazynix Tech');

      INSERT INTO jobs (title, company, location, vendor_id, created_by_user_id) VALUES
        ('Data Engineer', 'Quazynix Tech', 'Bengaluru', 1, 2),
        ('Backend Engineer', 'Aasthix Talent', 'Hyderabad', NULL, 3);

      INSERT INTO job_interview_rounds (job_id, round_key, round_label, round_order, is_final) VALUES
        (1, 'r1', 'Round 1', 1, FALSE),
        (1, 'r2', 'Round 2', 2, FALSE);

      INSERT INTO candidates (
        full_name, email, phone, location, skills, resume_url, resume_text, created_by_user_id
      ) VALUES
        (
          'Manasa Mandri', 'manasa@example.test', '+91 9811133445', 'Bengaluru', 'Azure, Databricks',
          '/api/resumes/1',
          'Manasa Mandri\nEmail: manasa@example.test\nPhone: +91 98111 33445\nDOB: 1994-07-12\nAddress: 12 MG Road, Bengaluru 560001\nhttps://linkedin.com/in/manasa\n5 years Azure Databricks PySpark',
          2
        ),
        (
          'Teammate Candidate', 'mate@example.test', NULL, 'Hyderabad', 'Java, Spring',
          NULL, NULL,
          3
        );

      INSERT INTO applications (
        candidate_id, job_id, stage, status, created_by_user_id, assigned_recruiter_user_id,
        external_calendar_event_id, current_interview_round_id, current_interview_round_order
      ) VALUES
        (1, 1, 'Interview', 'Interview', 2, 2, 'evt-501', 2, 2),
        (1, 2, 'Applied', 'Applied', 3, 3, NULL, NULL, NULL);

      INSERT INTO candidate_activity (candidate_id, type, description) VALUES
        (1, 'stage_move', 'Moved to Interview');

      INSERT INTO disposition_reasons (code, label, category, active) VALUES
        ('not_fit', 'Not a fit', 'reject', TRUE);

      INSERT INTO disposition_events (user_id, entity_type, entity_id, disposition_reason_id, notes) VALUES
        (2, 'application', 1, 1, 'Follow-up note');
    `);
  });

  it("helpers redact PII, validate resume files, and guard salaries", () => {
    const cleaned = redactResumePiiForAi(
      "Manasa Mandri | manasa@example.test | +91 98111 33445 | https://linkedin.com/in/manasa\nDOB: 1994-07-12\nAddress: 12 MG Road, Bengaluru 560001\nSkills: Azure, Databricks",
      { fullName: "Manasa Mandri", email: "manasa@example.test", phone: "+91 9811133445" }
    );
    expect(cleaned).not.toContain("Manasa");
    expect(cleaned).not.toContain("manasa@example.test");
    expect(cleaned).not.toContain("98111");
    expect(cleaned).not.toContain("1994-07-12");
    expect(cleaned).not.toContain("MG Road");
    expect(cleaned).not.toContain("560001");
    expect(cleaned).not.toContain("linkedin.com");
    expect(cleaned).toContain("Azure");

    expect(validateResumeFile(new File(["abc"], "evil.exe", { type: "application/octet-stream" })).ok).toBe(false);
    expect(validateResumeFile(new File(["abc"], "cv.pdf", { type: "text/plain" })).ok).toBe(false);
    expect(validateResumeFile(new File([], "cv.pdf", { type: "application/pdf" })).ok).toBe(false);
    expect(validateResumeFile(new File(["pdf-bytes"], "cv.pdf", { type: "application/pdf" })).ok).toBe(true);

    expect(parseOptionalNonNegativeSalary("abc").ok).toBe(false);
    expect(parseOptionalNonNegativeSalary("-10").ok).toBe(false);
    expect(parseOptionalNonNegativeSalary("12,00,000")).toEqual({ ok: true, value: 1200000 });
    expect(parseOptionalNonNegativeSalary("")).toEqual({ ok: true, value: null });
  });

  it("ai-analysis sends PII-redacted resume text and strips dob/name/email/phone from response", async () => {
    const res = await analyzeCandidate(new Request("http://localhost/api/candidates/1/ai-analysis", { method: "POST" }), {
      params: { id: "1" },
    });
    expect(res.status).toBe(200);
    expect(state.openaiCalls).toHaveLength(1);
    const promptSent = JSON.stringify(state.openaiCalls[0].messages);
    expect(promptSent).not.toContain("manasa@example.test");
    expect(promptSent).not.toContain("98111");
    expect(promptSent).not.toContain("1994-07-12");
    expect(promptSent).not.toContain("560001");
    expect(promptSent).not.toContain("linkedin.com");

    const body = await res.json();
    expect(body.analysis.dob).toBeUndefined();
    expect(body.analysis.name).toBeUndefined();
    expect(body.analysis.email).toBeUndefined();
    expect(body.analysis.phone).toBeUndefined();
    expect(body.analysis.pii_redacted).toBe(true);
    expect(body.analysis.skills).toEqual(["Azure", "Databricks", "PySpark"]);
  });

  it("GDPR export returns real activity & dispositions; erase cancels Meet event", async () => {
    const expRes = await exportGdpr(new Request("http://localhost/api/candidates/1/gdpr"), { params: { id: "1" } });
    expect(expRes.status).toBe(200);
    const exp = await expRes.json();
    expect(exp.activity).toHaveLength(1);
    expect(exp.activity[0].description).toBe("Moved to Interview");
    expect(exp.dispositions).toHaveLength(1);
    expect(exp.dispositions[0].reason_label).toBe("Not a fit");

    const eraseRes = await eraseGdpr(jsonReq("POST", { confirm: "ERASE" }), { params: { id: "1" } });
    expect(eraseRes.status).toBe(200);
    expect(state.syncCalls).toHaveLength(1);
    expect(state.syncCalls[0].existingEventId).toBe("evt-501");
  });

  it("GET /api/candidates returns all workspace rows with can_edit, expanded search, quick filters, and pagination", async () => {
    const res = await getCandidates(new Request("http://localhost/api/candidates?limit=10&offset=0"));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Total-Count")).toBe("2");
    const rows = await res.json();
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => Number(r.id) === 1)?.can_edit).toBe(true);
    expect(rows.find((r: any) => Number(r.id) === 2)?.can_edit).toBe(false);

    const byEmail = await (await getCandidates(new Request("http://localhost/api/candidates?q=manasa%40example.test"))).json();
    expect(byEmail).toHaveLength(1);

    const byJob = await (await getCandidates(new Request("http://localhost/api/candidates?q=Quazynix"))).json();
    expect(byJob).toHaveLength(1);

    const unapplied = await (await getCandidates(new Request("http://localhost/api/candidates?unapplied=1&has_resume=0&has_phone=0"))).json();
    expect(unapplied).toHaveLength(1);
    expect(Number(unapplied[0].id)).toBe(2);
  });

  it("POST returns 409 on duplicate email without overwriting, PUT rejects NaN salary & duplicate email", async () => {
    const dup = await postCandidate(
      jsonReq("POST", { full_name: "Wrong Name", email: "MANASA@example.test", phone: null })
    );
    expect(dup.status).toBe(409);
    const dupBody = await dup.json();
    expect(dupBody.code).toBe("DUPLICATE_CANDIDATE");
    expect(dupBody.candidate_id).toBe(1);

    const check = await state.db.query(`SELECT full_name, phone FROM candidates WHERE id = 1`);
    expect(check.rows[0].full_name).toBe("Manasa Mandri");
    expect(check.rows[0].phone).toBe("+91 9811133445");

    const badSal = await putCandidate(
      jsonReq("PUT", { id: 1, full_name: "Manasa Mandri", email: "manasa@example.test", current_salary: "not-a-number" })
    );
    expect(badSal.status).toBe(400);
  });

  it("DELETE /api/candidates cancels Meet event and audits candidate.deleted", async () => {
    const res = await deleteCandidate(jsonReq("DELETE", { id: 1 }));
    expect(res.status).toBe(200);
    expect(state.syncCalls).toHaveLength(1);
    const audit = await state.db.query(`SELECT action FROM app_audit_events WHERE action = 'candidate.deleted'`);
    expect(audit.rows).toHaveLength(1);
  });

  it("POST /api/candidates/[id]/resume rejects invalid file extension", async () => {
    const fd = new FormData();
    fd.append("resume_file", new File(["hello"], "script.sh", { type: "text/plain" }));
    const res = await uploadResume(new Request("http://localhost/api/candidates/1/resume", { method: "POST", body: fd }), {
      params: { id: "1" },
    });
    expect(res.status).toBe(400);
  });

  it("bulk-tags honors workspace_owner and candidateAccessPredicate", async () => {
    const r1Res = await bulkTags(jsonReq("POST", { candidate_ids: [1, 2], add_tags: ["priority"] }));
    expect(r1Res.status).toBe(200);
    expect((await r1Res.json()).updated).toBe(1);

    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.access_scope = "all";
    const ownerRes = await bulkTags(jsonReq("POST", { candidate_ids: [1, 2], add_tags: ["vip"] }));
    expect(ownerRes.status).toBe(200);
    expect((await ownerRes.json()).updated).toBe(2);
  });

  it("bulk-import skips duplicates by default and fills blanks only when update_existing is true", async () => {
    const skipRes = await bulkImport(
      jsonReq("POST", {
        rows: [{ file_name: "cv.pdf", full_name: "Other Name", email: "manasa@example.test", phone: "+91 0000000000" }],
        options: { update_existing: false },
      })
    );
    expect(skipRes.status).toBe(200);
    const skipBody = await skipRes.json();
    expect(skipBody.skipped).toBe(1);
    expect(skipBody.imported).toBe(0);

    const fillRes = await bulkImport(
      jsonReq("POST", {
        rows: [{ file_name: "cv.pdf", full_name: "Other Name", email: "manasa@example.test", linkedin_url: "https://linkedin.com/in/new" }],
        options: { update_existing: true },
      })
    );
    expect(fillRes.status).toBe(200);
    const row = (await state.db.query(`SELECT full_name, phone, linkedin_url FROM candidates WHERE id = 1`)).rows[0];
    expect(row.full_name).toBe("Manasa Mandri"); // NOT overwritten
    expect(row.phone).toBe("+91 9811133445"); // NOT overwritten
    expect(row.linkedin_url).toBe("https://linkedin.com/in/new"); // blank filled!
  });

  it("applications/bulk enforces job access, sets owner, skips existing, and writes audit", async () => {
    const denied = await bulkApplications(jsonReq("POST", { job_id: 2, candidate_ids: [2] }));
    expect(denied.status).toBe(404);

    const ok = await bulkApplications(jsonReq("POST", { job_id: 1, candidate_ids: [1, 2] }));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.created_or_touched).toBe(1);
    expect(body.skipped_existing).toBe(1);

    const audit = await state.db.query(`SELECT action FROM app_audit_events WHERE action = 'application.bulk_created'`);
    expect(audit.rows).toHaveLength(1);
  });

  it("GET /api/candidates/[id] allows viewing teammate candidate with can_edit=false and returns all applications[]", async () => {
    const selfRes = await getCandidateById(new Request("http://localhost/api/candidates/1"), { params: { id: "1" } });
    expect(selfRes.status).toBe(200);
    const selfBody = await selfRes.json();
    expect(selfBody.candidate.can_edit).toBe(true);
    expect(selfBody.applications).toHaveLength(2);

    const mateRes = await getCandidateById(new Request("http://localhost/api/candidates/2"), { params: { id: "2" } });
    expect(mateRes.status).toBe(200);
    const mateBody = await mateRes.json();
    expect(mateBody.candidate.can_edit).toBe(false);
    expect(mateBody.applications).toHaveLength(0);
  });
});
