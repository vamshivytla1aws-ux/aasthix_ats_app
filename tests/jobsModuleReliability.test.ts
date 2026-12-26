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
      "jobs.view": true,
      "jobs.manage": true,
      "approvals.manage": true,
      "pipeline.manage": true,
      "candidates.view": true,
      "vendors.view": true,
    } as Record<string, boolean>,
  },
  syncCalls: [] as Array<Record<string, unknown>>,
  redisStore: new Map<string, unknown>(),
  openAiPrompts: [] as string[],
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

vi.mock("@/lib/services/cacheService", () => ({
  getRedisJson: async (key: string) => state.redisStore.get(key) ?? null,
  setRedisJson: async (key: string, val: unknown) => {
    state.redisStore.set(key, val);
  },
}));

vi.mock("@/lib/openaiChat", () => ({
  openAiChatTimeoutMs: () => 5000,
  isAbortError: () => false,
  fetchOpenAiChatCompletions: async (body: { messages?: Array<{ content?: string }> }) => {
    const promptText = (body.messages ?? []).map((m) => m.content ?? "").join("\n");
    state.openAiPrompts.push(promptText);
    return {
      ok: false,
      status: 500,
      text: async () => "simulated outage",
      json: async () => ({}),
    };
  },
  fetchOpenAiChatJson: async () => {
    throw new Error("simulated outage");
  },
}));

import { GET as listJobs, POST as createJob } from "@/app/api/jobs/route";
import { GET as getJob, PUT as putJob, PATCH as patchJob, DELETE as deleteJob } from "@/app/api/jobs/[id]/route";
import { GET as getSkillMatches } from "@/app/api/jobs/[id]/skill-matches/route";
import { GET as getJobTeam, POST as addJobTeam, DELETE as removeJobTeam } from "@/app/api/job-team/route";
import { POST as submitApproval, PATCH as decideApproval } from "@/app/api/approvals/route";
import { PUT as putQuestions } from "@/app/api/jobs/[id]/interview-questions/route";
import { POST as importDocx } from "@/app/api/jobs/import-jd-docx/route";
import { POST as socialDraft } from "@/app/api/jobs/[id]/social-draft/route";
import { getPublicCareersJob } from "@/lib/careersPublicJob";
import { resolveCandidateResumeForMatchDetailed } from "@/lib/candidateResumeForMatch";
import { buildCompactAiCandidateProfile } from "@/lib/candidateDerivedProfile";
import { evaluateBatch } from "@/lib/aiMatcher/batchEvaluate";
import { pairRerankScores } from "@/lib/matchJobs/pairRerank";
import { jobStatusRequiresDispositionReason } from "@/lib/dispositionRules";

async function seedSchema(db: PGlite) {
  await db.exec(`
    CREATE TABLE users (
      id BIGSERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'recruiter',
      access_scope TEXT NOT NULL DEFAULT 'own',
      is_active BOOLEAN NOT NULL DEFAULT true
    );
    CREATE TABLE vendors (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      created_by_user_id BIGINT
    );
    CREATE TABLE jobs (
      id BIGSERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      location TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open',
      open_positions INT NOT NULL DEFAULT 1,
      employment_type TEXT DEFAULT 'Full Time',
      experience_requirement TEXT,
      description TEXT,
      vendor_id BIGINT REFERENCES vendors(id) ON DELETE SET NULL,
      pipeline_wip_limits JSONB,
      created_by_user_id BIGINT REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE job_team (
      id BIGSERIAL PRIMARY KEY,
      job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (job_id, user_id, role)
    );
    CREATE TABLE candidates (
      id BIGSERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      skills TEXT,
      location TEXT,
      notice_period TEXT,
      resume_text TEXT,
      created_by_user_id BIGINT REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE applications (
      id BIGSERIAL PRIMARY KEY,
      job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
      stage TEXT NOT NULL DEFAULT 'Applied',
      status TEXT NOT NULL DEFAULT 'Applied',
      interview_datetime TIMESTAMPTZ,
      interview_attendee_emails JSONB,
      external_calendar_event_id TEXT,
      meet_link TEXT,
      created_by_user_id BIGINT,
      assigned_recruiter_user_id BIGINT,
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (candidate_id, job_id)
    );
    CREATE TABLE job_skill_profiles (
      job_id BIGINT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      must_have_skills TEXT,
      nice_to_have_skills TEXT,
      role_keywords TEXT,
      extraction_mode TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE candidate_job_matches (
      id BIGSERIAL PRIMARY KEY,
      job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
      match_score INT NOT NULL DEFAULT 0,
      matched_skills TEXT,
      missing_must_have TEXT,
      match_breakdown JSONB DEFAULT '{}'::jsonb,
      match_score_no_ai INT,
      hire_probability INT,
      decision_no_ai TEXT,
      no_ai_rank INT,
      ai_rerank_score INT,
      ai_rerank_decision TEXT,
      ai_rerank_reason TEXT,
      ai_rerank_rank INT,
      already_applied BOOLEAN DEFAULT false,
      application_stage TEXT,
      computed_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (job_id, candidate_id)
    );
    CREATE TABLE disposition_reasons (
      id BIGSERIAL PRIMARY KEY,
      label TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'job_close',
      active BOOLEAN NOT NULL DEFAULT true
    );
    CREATE TABLE disposition_events (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT,
      entity_type TEXT NOT NULL,
      entity_id BIGINT NOT NULL,
      disposition_reason_id BIGINT REFERENCES disposition_reasons(id),
      notes TEXT,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE approval_requests (
      id BIGSERIAL PRIMARY KEY,
      job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      requester_id BIGINT NOT NULL REFERENCES users(id),
      approver_id BIGINT REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending',
      notes TEXT,
      decided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE job_interview_questions (
      id BIGSERIAL PRIMARY KEY,
      job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      question TEXT NOT NULL,
      reference_answer TEXT,
      sort_order INT NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE application_interview_question_feedback (
      id BIGSERIAL PRIMARY KEY,
      application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      question_id BIGINT NOT NULL REFERENCES job_interview_questions(id) ON DELETE CASCADE,
      asked BOOLEAN DEFAULT false,
      rating INT,
      notes TEXT
    );
    CREATE TABLE app_audit_events (
      id BIGSERIAL PRIMARY KEY,
      actor_user_id BIGINT,
      action TEXT NOT NULL,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

describe("Jobs module Batch 1 reliability & security", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await seedSchema(state.db);
  });

  afterAll(async () => {
    if (state.db) await state.db.close();
  });

  beforeEach(async () => {
    state.syncCalls = [];
    state.openAiPrompts = [];
    state.redisStore.clear();
    process.env.OPENAI_API_KEY = "test-key";
    process.env.CAREERS_PUBLISHER_USER_ID = "2";
    state.access = {
      user_id: 2,
      role: "recruiter",
      email: "r1@example.test",
      access_scope: "own",
      permissions: {
        "jobs.view": true,
        "jobs.manage": true,
        "approvals.manage": true,
        "pipeline.manage": true,
        "candidates.view": true,
        "vendors.view": true,
      },
    };
    await state.db.exec(`
      TRUNCATE app_audit_events, application_interview_question_feedback, job_interview_questions,
               approval_requests, disposition_events, disposition_reasons, candidate_job_matches,
               job_skill_profiles, applications, candidates, job_team, jobs, vendors, users
      RESTART IDENTITY CASCADE;
      INSERT INTO users (id, full_name, email, role, access_scope) VALUES
        (1, 'Owner One', 'owner@example.test', 'workspace_owner', 'all'),
        (2, 'Recruiter One', 'r1@example.test', 'recruiter', 'own'),
        (3, 'Recruiter Two', 'r2@example.test', 'recruiter', 'own');
      INSERT INTO vendors (id, name, created_by_user_id) VALUES
        (10, 'Aasthix Talent', 2),
        (11, 'Private Client', 3);
      INSERT INTO jobs (id, title, company, location, status, open_positions, vendor_id, description, created_by_user_id) VALUES
        (100, 'Data Engineer', 'Aasthix', 'Bengaluru', 'Open', 3, 10, 'Azure Databricks PySpark', 2),
        (101, 'Secret Role', 'OtherCo', 'Mumbai', 'Open', 1, 11, 'Confidential JD', 3),
        (102, 'Draft Role', 'Aasthix', 'Hyderabad', 'Draft', 2, 10, 'Need React Native', 2);
      INSERT INTO candidates (id, full_name, email, phone, skills, resume_text, created_by_user_id) VALUES
        (200, 'Priya Sharma', 'priya@secret.test', '+91 9876543210', 'Azure, Databricks', 'Priya Sharma priya@secret.test +91 9876543210 DOB: 1994-01-01', 2),
        (201, 'Rohan Verma', 'rohan@other.test', '+91 9123456789', 'Java, Spring', 'Rohan Verma rohan@other.test', 3);
      INSERT INTO candidate_job_matches (job_id, candidate_id, match_score) VALUES
        (100, 200, 88),
        (101, 201, 91);
      INSERT INTO applications (id, job_id, candidate_id, stage, status, external_calendar_event_id, created_by_user_id) VALUES
        (300, 100, 200, 'Interview', 'Interview', 'gcal-evt-99', 2);
      INSERT INTO disposition_reasons (id, label, category, active) VALUES
        (1, 'Position filled', 'job_close', true);
    `);
  });

  it("redacts candidate PII from AI matching prompts, fallback text, and Redis cache", async () => {
    const fallback = await resolveCandidateResumeForMatchDetailed({
      id: 200,
      full_name: "Priya Sharma",
      skills: null,
      location: "Bengaluru",
    });
    expect(fallback.text).not.toContain("Priya Sharma");
    expect(fallback.text).toContain("candidate #200");

    const compact = buildCompactAiCandidateProfile(
      {
        id: 200,
        skills: "Azure, Databricks",
        experience_summary: "Priya Sharma priya@secret.test +91 9876543210 built Lakehouse pipelines",
        location: "12 MG Road Bengaluru 560001",
      },
      {
        id: "200",
        match_score: 80,
        decision: "Proceed",
        matched_required_skills: ["Azure"],
        missing_required_skills: [],
      } as any,
      1
    );
    expect(compact.location).toBeNull();
    expect(compact.recent_experience_summary).not.toContain("priya@secret.test");
    expect(compact.recent_experience_summary).not.toContain("9876543210");

    await evaluateBatch("Need Azure Databricks engineer", [
      {
        id: 200,
        name: "Priya Sharma",
        resumeText: "Priya Sharma priya@secret.test +91 9876543210 DOB: 1994-05-10 Azure Databricks",
      },
    ]);
    await pairRerankScores("Need Azure engineer", [
      {
        id: 200,
        name: "Priya Sharma",
        snippet: "Priya Sharma priya@secret.test +91 9876543210 Azure",
      },
    ]);
    expect(state.openAiPrompts.length).toBeGreaterThanOrEqual(2);
    for (const p of state.openAiPrompts) {
      expect(p).not.toContain("Priya Sharma");
      expect(p).not.toContain("priya@secret.test");
      expect(p).not.toContain("9876543210");
    }
    // Failed scoring_unavailable outage results must NEVER be cached in Redis
    expect(state.redisStore.size).toBe(0);
  });

  it("blocks path traversal in resume file resolution", async () => {
    const res = await resolveCandidateResumeForMatchDetailed({
      id: 200,
      full_name: "Priya Sharma",
      skills: null,
      location: null,
      resume_url: "/api/resume/../../package.json",
    });
    expect(res.source).toBe("none");
    expect(res.text).not.toContain('"dependencies"');
  });

  it("enforces row scoping on skill-matches, job-team, and public careers job", async () => {
    const resSkill = await getSkillMatches(new Request("http://test/api/jobs/101/skill-matches"), {
      params: { id: "101" },
    });
    expect(resSkill.status).toBe(404);

    const resTeamMissing = await getJobTeam(new Request("http://test/api/job-team"));
    expect(resTeamMissing.status).toBe(400);

    const resTeamOther = await addJobTeam(
      new Request("http://test/api/job-team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: 101, user_id: 2, role: "recruiter" }),
      })
    );
    expect(resTeamOther.status).toBe(404);

    // Public careers portal mirrors all Open company jobs when CAREERS_PUBLISHER_USER_ID is set
    const pubOther = await getPublicCareersJob(101);
    expect(pubOther.job?.id).toBe(101);
    const pubOwn = await getPublicCareersJob(100);
    expect(pubOwn.job?.id).toBe(100);

    // social-draft rejects non-owner with 404
    const sd = await socialDraft(
      new Request("http://test/api/jobs/101/social-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "linkedin" }),
      }),
      { params: Promise.resolve({ id: "101" }) }
    );
    expect(sd.status).toBe(404);
  });

  it("grants job_team visibility regardless of access_scope='own' while blocking observer mutations", async () => {
    // Owner adds Recruiter One (access_scope='own') to Job 101 as observer
    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.access_scope = "all";
    const added = await addJobTeam(
      new Request("http://test/api/job-team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: 101, user_id: 2, role: "observer" }),
      })
    );
    expect(added.status).toBe(201);

    // Switch back to Recruiter One (access_scope='own')
    state.access.user_id = 2;
    state.access.role = "recruiter";
    state.access.access_scope = "own";

    const matches = await getSkillMatches(new Request("http://test/api/jobs/101/skill-matches"), {
      params: { id: "101" },
    });
    expect(matches.status).toBe(200);

    // Observer MUST NOT be allowed to mutate job 101
    const patchRes = await patchJob(
      new Request("http://test/api/jobs/101", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open_positions: 5 }),
      }),
      { params: { id: "101" } }
    );
    expect(patchRes.status).toBe(404);

    // Cleanup helper coverage
    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.access_scope = "all";
    const delTeam = await removeJobTeam(
      new Request("http://test/api/job-team", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: 101, user_id: 2, role: "observer" }),
      })
    );
    expect(delTeam.status).toBe(200);
  });

  it("blocks self-approval and completes cross-user approval transition", async () => {
    const sub = await submitApproval(
      new Request("http://test/api/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: 102, notes: "Need approval" }),
      })
    );
    expect(sub.status).toBe(201);
    const created = (await sub.json()) as { id: number };

    // Self-approve must fail with 403
    const selfRes = await decideApproval(
      new Request("http://test/api/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.id, action: "approve" }),
      })
    );
    expect(selfRes.status).toBe(403);

    // Owner approves
    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.access_scope = "all";
    const okRes = await decideApproval(
      new Request("http://test/api/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.id, action: "approve" }),
      })
    );
    expect(okRes.status).toBe(200);

    const jobRow = await state.db.query("SELECT status FROM jobs WHERE id = 102");
    expect(jobRow.rows[0].status).toBe("Open");
  });

  it("enriches GET /api/jobs with counts, owner, can_edit, filters, and validates POST/PUT/PATCH", async () => {
    const listRes = await listJobs(new Request("http://test/api/jobs?limit=2&offset=0&sort=applicants"));
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("X-Total-Count")).toBe("3");
    const rows = (await listRes.json()) as Array<Record<string, any>>;
    expect(rows.length).toBe(2);
    expect(rows[0].id).toBe(100);
    expect(rows[0].application_count).toBe(1);
    expect(rows[0].stage_counts.interview).toBe(1);
    expect(rows[0].owner_name).toBe("Recruiter One");
    expect(rows[0].can_edit).toBe(true);

    const fullListRes = await listJobs(new Request("http://test/api/jobs?sort=applicants"));
    const allRows = (await fullListRes.json()) as Array<Record<string, any>>;
    const otherRow = allRows.find((r) => r.id === 101);
    expect(otherRow?.can_edit).toBe(false);

    // Rejects invalid status & float open_positions
    const badStatus = await createJob(
      new Request("http://test/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "X", company: "Y", location: "Z", status: "Bogus" }),
      })
    );
    expect(badStatus.status).toBe(400);

    const badPos = await createJob(
      new Request("http://test/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "X", company: "Y", location: "Z", open_positions: 1.5 }),
      })
    );
    expect(badPos.status).toBe(400);

    // Rejects private vendor owned by user 3
    const badVendor = await createJob(
      new Request("http://test/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "X", company: "Y", location: "Z", vendor_id: 11 }),
      })
    );
    expect(badVendor.status).toBe(400);

    // Valid create logs job.created
    const okCreate = await createJob(
      new Request("http://test/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Backend Eng", company: "Aasthix", location: "Pune", open_positions: 2, vendor_id: 10 }),
      })
    );
    expect(okCreate.status).toBe(201);

    // Case-insensitive disposition check
    expect(jobStatusRequiresDispositionReason("closed")).toBe(true);
    const noReason = await patchJob(
      new Request("http://test/api/jobs/100", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "closed" }),
      }),
      { params: { id: "100" } }
    );
    expect(noReason.status).toBe(400);

    const withReason = await putJob(
      new Request("http://test/api/jobs/100", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Data Engineer",
          company: "Aasthix",
          location: "Bengaluru",
          status: "closed",
          open_positions: 3,
          disposition_reason_id: 1,
        }),
      }),
      { params: { id: "100" } }
    );
    expect(withReason.status).toBe(200);
    expect(((await withReason.json()) as { status: string }).status).toBe("Closed");

    const getRes = await getJob(new Request("http://test/api/jobs/101"), { params: { id: "101" } });
    expect(getRes.status).toBe(200);
    expect(((await getRes.json()) as { can_edit: boolean }).can_edit).toBe(false);
  });

  it("preserves interviewer feedback when updating job interview questions", async () => {
    const qIns = await state.db.query(
      `INSERT INTO job_interview_questions (job_id, category, question, sort_order)
       VALUES (100, 'technical', 'Explain Delta Lake', 1) RETURNING id`
    );
    const qid = Number(qIns.rows[0].id);
    await state.db.query(
      `INSERT INTO application_interview_question_feedback (application_id, question_id, asked, rating, notes)
       VALUES (300, $1, true, 5, 'Strong answer')`,
      [qid]
    );

    // Replace list WITHOUT the original question — row with feedback must NOT be cascade-deleted
    const saveRes = await putQuestions(
      new Request("http://test/api/jobs/100/interview-questions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questions: [{ category: "hr", question: "Notice period?", sort_order: 1 }],
        }),
      }),
      { params: { id: "100" } }
    );
    expect(saveRes.status).toBe(200);
    const body = (await saveRes.json()) as { preserved_with_feedback: number };
    expect(body.preserved_with_feedback).toBe(1);

    const fb = await state.db.query(`SELECT COUNT(*)::int AS c FROM application_interview_question_feedback`);
    expect(fb.rows[0].c).toBe(1);
  });

  it("cancels linked Google Meet event and logs audit event on job delete", async () => {
    const delRes = await deleteJob(new Request("http://test/api/jobs/100", { method: "DELETE" }), {
      params: { id: "100" },
    });
    expect(delRes.status).toBe(200);
    expect(state.syncCalls.length).toBe(1);
    expect(state.syncCalls[0].action).toBe("cancel");
    expect(state.syncCalls[0].existingEventId).toBe("gcal-evt-99");

    const audits = await state.db.query(`SELECT action FROM app_audit_events WHERE action = 'job.deleted'`);
    expect(audits.rows.length).toBe(1);
  });

  it("rejects empty and non-ZIP fake .docx uploads", async () => {
    const form = new FormData();
    form.append("file", new File(["not a real zip"], "fake.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    const res = await importDocx(new Request("http://test/api/jobs/import-jd-docx", { method: "POST", body: form }));
    expect(res.status).toBe(400);

    const emptyForm = new FormData();
    emptyForm.append("file", new File([], "empty.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    const emptyRes = await importDocx(new Request("http://test/api/jobs/import-jd-docx", { method: "POST", body: emptyForm }));
    expect(emptyRes.status).toBe(400);
  });
});
