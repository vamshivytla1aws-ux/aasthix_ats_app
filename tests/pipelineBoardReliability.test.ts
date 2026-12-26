import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    user_id: 2,
    role: "recruiter",
    email: "recruiter@example.test",
    access_scope: "own",
    permissions: {
      "pipeline.view": true,
      "pipeline.manage": true,
      "jobs.view": true,
    } as Record<string, boolean>,
  },
  syncCalls: [] as Array<Record<string, unknown>>,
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

vi.mock("@/lib/screeningWorkflow", () => ({
  createAndSendScreeningTest: async () => ({}),
}));

vi.mock("@/lib/sendEmail", () => ({
  sendEmailMessage: async () => ({ sent: false, detail: "mocked" }),
}));

import { GET as getApplications, POST as postApplication, PATCH as patchApplication } from "@/app/api/applications/route";
import { DELETE as deleteApplication } from "@/app/api/applications/[id]/route";
import { POST as bulkStage } from "@/app/api/applications/bulk-stage/route";
import { POST as bulkAssign } from "@/app/api/applications/bulk-assign/route";
import { GET as getRecruiters } from "@/app/api/pipeline/recruiters/route";
import { GET as getAnalyticsPipeline } from "@/app/api/analytics/pipeline/route";

function jsonReq(method: string, body: unknown, url = "http://localhost/api/applications") {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Pipeline board Batch 1 backend reliability", () => {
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

      CREATE TABLE candidates (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT,
        phone TEXT
      );

      CREATE TABLE jobs (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        company TEXT,
        location TEXT,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'Open',
        created_by_user_id BIGINT REFERENCES users(id)
      );

      CREATE TABLE job_team (
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'recruiter',
        PRIMARY KEY (job_id, user_id)
      );

      CREATE TABLE job_interview_rounds (
        id BIGSERIAL PRIMARY KEY,
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        round_key TEXT NOT NULL,
        round_label TEXT NOT NULL,
        round_order INT NOT NULL,
        is_final BOOLEAN NOT NULL DEFAULT FALSE,
        created_by_user_id BIGINT,
        UNIQUE (job_id, round_key)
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
        interview_scheduled BOOLEAN NOT NULL DEFAULT FALSE,
        interview_datetime TIMESTAMPTZ,
        interview_reschedule_reason TEXT,
        interview_cancel_reason TEXT,
        interview_no_show BOOLEAN NOT NULL DEFAULT FALSE,
        reminder_sent BOOLEAN NOT NULL DEFAULT FALSE,
        interview_substatus TEXT,
        interview_completed_at TIMESTAMPTZ,
        interview_status_note TEXT,
        interview_attendee_emails JSONB NOT NULL DEFAULT '[]'::jsonb,
        calendar_provider TEXT,
        external_calendar_event_id TEXT,
        meet_link TEXT,
        calendar_organizer_email TEXT,
        calendar_last_synced_at TIMESTAMPTZ,
        calendar_sync_status TEXT,
        calendar_sync_error TEXT,
        current_interview_round_id BIGINT REFERENCES job_interview_rounds(id) ON DELETE SET NULL,
        current_interview_round_order INT,
        interview_round_status TEXT NOT NULL DEFAULT 'not_started',
        rejected_in_round_order INT,
        selected_after_rounds INT,
        final_outcome TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (candidate_id, job_id)
      );

      CREATE TABLE application_onboarding_packets (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        status TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE application_interview_round_events (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        job_id BIGINT,
        previous_round_order INT,
        new_round_order INT,
        previous_round_label TEXT,
        new_round_label TEXT,
        event_type TEXT,
        audience TEXT,
        created_by_user_id BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE alerts (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unread',
        read_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, application_id, type)
      );

      CREATE TABLE candidate_activity (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT NOT NULL,
        type TEXT,
        description TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE activity_timeline (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT,
        candidate_id BIGINT,
        application_id BIGINT,
        event_type TEXT,
        message TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE screening_audit_events (
        id BIGSERIAL PRIMARY KEY,
        event_type TEXT,
        application_id BIGINT,
        test_id BIGINT,
        candidate_id BIGINT,
        created_by_user_id BIGINT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE disposition_reasons (
        id BIGSERIAL PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        category TEXT NOT NULL,
        sort_order INT NOT NULL DEFAULT 0,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE disposition_events (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT,
        entity_type TEXT NOT NULL,
        entity_id BIGINT NOT NULL,
        disposition_reason_id BIGINT NOT NULL,
        notes TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }, 30_000);

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(async () => {
    state.syncCalls = [];
    state.access = {
      user_id: 2,
      role: "recruiter",
      email: "recruiter@example.test",
      access_scope: "own",
      permissions: { "pipeline.view": true, "pipeline.manage": true, "jobs.view": true },
    };

    await state.db.exec(`
      TRUNCATE
        disposition_events, disposition_reasons, screening_audit_events,
        application_stage_history, app_audit_events, activity_timeline,
        candidate_activity, alerts, application_interview_round_events,
        application_onboarding_packets, applications, job_interview_rounds,
        job_team, jobs, candidates, users
      RESTART IDENTITY CASCADE;

      INSERT INTO users (full_name, email, role, access_scope, is_active, employment_status) VALUES
        ('Admin Owner', 'admin@example.test', 'workspace_owner', 'all', TRUE, 'active'),
        ('Recruiter One', 'r1@example.test', 'recruiter', 'own', TRUE, 'active'),
        ('Recruiter Two', 'r2@example.test', 'recruiter', 'own', TRUE, 'active'),
        ('Former User', 'former@example.test', 'recruiter', 'own', TRUE, 'resigned'),
        ('Disabled User', 'off@example.test', 'recruiter', 'own', FALSE, 'active');

      INSERT INTO candidates (full_name, email, phone) VALUES
        ('Ananthu PV', 'ananthu@example.test', '+91 9845011234'),
        ('Rohit Katare', 'rohit@example.test', '+91 9765422109'),
        ('Manasa Mandri', 'manasa@example.test', '+91 9811133445'),
        ('Suresh Reddy', 'suresh@example.test', '+91 9849055667');

      INSERT INTO jobs (title, company, location, created_by_user_id) VALUES
        ('React Native Developer', 'Quazynix Tech', 'Hyderabad', 1),
        ('Data Engineer', 'Aasthix Talent', 'Bengaluru', 3);

      INSERT INTO job_interview_rounds (job_id, round_key, round_label, round_order, is_final, created_by_user_id) VALUES
        (1, 'round_1', 'Round 1', 1, FALSE, 1),
        (1, 'round_2', 'Round 2', 2, FALSE, 1);

      INSERT INTO disposition_reasons (code, label, category, active) VALUES
        ('skill_mismatch', 'Skill mismatch', 'reject', TRUE);

      -- App 1: owned by Recruiter 1 (id 2), Interview with Meet event & round 2
      INSERT INTO applications (
        candidate_id, job_id, stage, status, created_by_user_id, assigned_recruiter_user_id,
        interview_scheduled, interview_datetime, interview_substatus, external_calendar_event_id,
        current_interview_round_id, current_interview_round_order, interview_round_status, updated_at
      ) VALUES (
        1, 1, 'Interview', 'Interview', 2, 2,
        TRUE, NOW() + INTERVAL '2 hours', 'scheduled', 'evt-101',
        2, 2, 'in_progress', NOW() - INTERVAL '1 day'
      );

      -- App 2: owned by Recruiter 2 (id 3), Applied & stale (10d)
      INSERT INTO applications (
        candidate_id, job_id, stage, status, created_by_user_id, assigned_recruiter_user_id, updated_at
      ) VALUES (
        2, 1, 'Applied', 'Applied', 3, 3, NOW() - INTERVAL '10 days'
      );

      -- App 3: unassigned, Screening Failed
      INSERT INTO applications (
        candidate_id, job_id, stage, status, created_by_user_id, assigned_recruiter_user_id, updated_at
      ) VALUES (
        3, 2, 'Screening Failed', 'Screening Failed', 3, NULL, NOW() - INTERVAL '3 days'
      );

      -- App 4: Rejected
      INSERT INTO applications (
        candidate_id, job_id, stage, status, created_by_user_id, assigned_recruiter_user_id, updated_at
      ) VALUES (
        4, 2, 'Rejected', 'Rejected', 1, 2, NOW() - INTERVAL '5 days'
      );

      INSERT INTO alerts (user_id, application_id, type, message, status) VALUES
        (3, 1, 'interview_reminder', 'Upcoming interview', 'unread');
    `);
  });

  it("GET returns all applications with accurate can_edit, search, filters, sort, and pagination", async () => {
    const res = await getApplications(new Request("http://localhost/api/applications?include_rejected=0&sort=stale"));
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Array<{ id: string | number; stage: string; can_edit: boolean }>;
    expect(rows.map((r) => Number(r.id))).toEqual([2, 3, 1]);
    expect(rows.find((r) => Number(r.id) === 1)?.can_edit).toBe(true);
    expect(rows.find((r) => Number(r.id) === 2)?.can_edit).toBe(false);
    expect(rows.find((r) => Number(r.id) === 3)?.can_edit).toBe(false);
    expect(rows.some((r) => r.stage === "Rejected")).toBe(false);

    // Search by phone, email, and job title
    const byPhone = await (await getApplications(new Request("http://localhost/api/applications?q=9845011234"))).json();
    expect(byPhone).toHaveLength(1);
    expect(Number(byPhone[0].id)).toBe(1);

    const byJob = await (await getApplications(new Request("http://localhost/api/applications?q=Data%20Engineer"))).json();
    expect(byJob.map((r: any) => Number(r.id)).sort()).toEqual([3, 4]);

    // Unassigned filter
    const unassigned = await (await getApplications(new Request("http://localhost/api/applications?assigned_to=unassigned"))).json();
    expect(unassigned.map((r: any) => Number(r.id))).toEqual([3]);

    // Pagination + X-Total-Count
    const pagedRes = await getApplications(new Request("http://localhost/api/applications?limit=2&offset=0&sort=name"));
    expect(pagedRes.headers.get("X-Total-Count")).toBe("4");
    const paged = await pagedRes.json();
    expect(paged).toHaveLength(2);
    expect(paged[0].candidate_full_name).toBe("Ananthu PV");
  });

  it("GET rejects invalid sort parameter", async () => {
    const res = await getApplications(new Request("http://localhost/api/applications?sort=drop_table"));
    expect(res.status).toBe(400);
  });

  it("POST returns 409 instead of resetting stage on duplicate candidate+job, and rejects inactive owners", async () => {
    const dupRes = await postApplication(jsonReq("POST", { candidate_id: 1, job_id: 1, stage: "Applied" }));
    expect(dupRes.status).toBe(409);
    const dupBody = await dupRes.json();
    expect(dupBody.code).toBe("DUPLICATE_APPLICATION");
    expect(Number(dupBody.application_id)).toBe(1);
    expect(dupBody.stage).toBe("Interview");

    const rowCheck = await state.db.query(`SELECT stage FROM applications WHERE id = 1`);
    expect(rowCheck.rows[0].stage).toBe("Interview");

    const inactiveRes = await postApplication(
      jsonReq("POST", { candidate_id: 4, job_id: 1, assigned_recruiter_user_id: 4 })
    );
    expect(inactiveRes.status).toBe(400);
  });

  it("GET /api/pipeline/recruiters excludes inactive and resigned users", async () => {
    const res = await getRecruiters();
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Array<{ email: string }>;
    const emails = rows.map((r) => r.email);
    expect(emails).toContain("admin@example.test");
    expect(emails).toContain("r1@example.test");
    expect(emails).toContain("r2@example.test");
    expect(emails).not.toContain("former@example.test");
    expect(emails).not.toContain("off@example.test");
  });

  it("bulk-stage resets interview fields, sets final_outcome, expires alerts, writes timeline, cancels Meet, and reports forbidden IDs", async () => {
    const res = await bulkStage(
      jsonReq("POST", { application_ids: [1, 2], stage: "Rejected", disposition_reason_id: 1, stage_change_reason: "Closed req" })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updated).toBe(1);
    expect(body.errors).toEqual([{ id: 2, error: "not found or forbidden" }]);

    const app1 = (await state.db.query(`SELECT * FROM applications WHERE id = 1`)).rows[0];
    expect(app1.stage).toBe("Rejected");
    expect(app1.interview_scheduled).toBe(false);
    expect(app1.interview_datetime).toBeNull();
    expect(app1.interview_substatus).toBeNull();
    expect(app1.current_interview_round_id).toBeNull();
    expect(app1.current_interview_round_order).toBeNull();
    expect(app1.interview_round_status).toBe("not_started");
    expect(app1.rejected_in_round_order).toBe(2);
    expect(app1.final_outcome).toBe("rejected");

    const alertRow = (await state.db.query(`SELECT status FROM alerts WHERE user_id = 3 AND application_id = 1`)).rows[0];
    expect(alertRow.status).toBe("expired");

    const timeline = (await state.db.query(`SELECT message FROM activity_timeline WHERE application_id = 1`)).rows;
    expect(timeline.length).toBeGreaterThanOrEqual(1);
    const disp = (await state.db.query(`SELECT disposition_reason_id FROM disposition_events WHERE entity_id = 1`)).rows;
    expect(disp).toHaveLength(1);
    expect(state.syncCalls).toHaveLength(1);
    expect(state.syncCalls[0].action).toBe("cancel");
  });

  it("PATCH notifies DB row owner on interview_complete and rejects inactive owner on assign", async () => {
    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.access_scope = "all";

    const badAssign = await patchApplication(
      jsonReq("PATCH", { id: 1, assigned_recruiter_user_id: 5 })
    );
    expect(badAssign.status).toBe(400);

    const completeRes = await patchApplication(
      jsonReq("PATCH", { id: 1, interview_substatus: "completed_followup" })
    );
    expect(completeRes.status).toBe(200);

    const alertRes = await state.db.query(
      `SELECT user_id, type FROM alerts WHERE application_id = 1 AND type = 'interview_complete' ORDER BY user_id ASC`
    );
    expect(alertRes.rows.map((r: any) => Number(r.user_id))).toEqual([1, 2]);
  });

  it("bulk-assign validates active user, writes audit log, and notifies new owner", async () => {
    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.access_scope = "all";

    const badRes = await bulkAssign(
      jsonReq("POST", { application_ids: [2, 3], assigned_recruiter_user_id: 4 })
    );
    expect(badRes.status).toBe(400);

    const okRes = await bulkAssign(
      jsonReq("POST", { application_ids: [2, 3], assigned_recruiter_user_id: 2 })
    );
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).updated).toBe(2);

    const audits = await state.db.query(`SELECT action FROM app_audit_events WHERE action = 'application.bulk_assigned'`);
    expect(audits.rows).toHaveLength(1);

    const alerts = await state.db.query(
      `SELECT application_id FROM alerts WHERE user_id = 2 AND type = 'application_assigned' ORDER BY application_id ASC`
    );
    expect(alerts.rows.map((r: any) => Number(r.application_id))).toEqual([2, 3]);
  });

  it("DELETE cancels linked Google Meet event and logs application.deleted audit event", async () => {
    const res = await deleteApplication(new Request("http://localhost/api/applications/1", { method: "DELETE" }), {
      params: { id: "1" },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.calendar_event_cancelled).toBe(true);
    expect(state.syncCalls).toHaveLength(1);
    expect(state.syncCalls[0].existingEventId).toBe("evt-101");

    const audit = await state.db.query(`SELECT action, metadata FROM app_audit_events WHERE action = 'application.deleted'`);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].metadata.application_id).toBe(1);
  });

  it("analytics/pipeline includes Screening Failed, aligns pipeline.view scope, and computes cumulative funnel conversion", async () => {
    // Scoped recruiter (access_scope: "own") sees only their own assigned/created apps (App 1 = Interview, App 4 = Rejected)
    const scopedRes = await getAnalyticsPipeline(new Request("http://localhost/api/analytics/pipeline"));
    expect(scopedRes.status).toBe(200);
    const scopedBody = await scopedRes.json();
    expect(scopedBody.stage_counts["Screening Failed"]).toBe(0);
    expect(scopedBody.stage_counts.Applied).toBe(0);
    expect(scopedBody.stage_counts.Interview).toBe(1);
    expect(scopedBody.stage_counts.Rejected).toBe(1);

    // Workspace owner sees the full workspace funnel
    state.access.user_id = 1;
    state.access.role = "workspace_owner";
    state.access.access_scope = "all";
    const res = await getAnalyticsPipeline(new Request("http://localhost/api/analytics/pipeline"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stage_counts["Screening Failed"]).toBe(1);
    expect(body.stage_counts.Applied).toBe(1);
    expect(body.stage_counts.Interview).toBe(1);
    expect(body.stage_counts.Rejected).toBe(1);
    // Reached Screening = Screening(0) + Screening Failed(1) + Interview(1) + Selected(0) = 2
    // Reached Applied = Applied(1) + 2 = 3 => 2/3 = 67%
    expect(body.flow).toEqual([
      { from: "Applied", to: "Screening", conversion_pct: 67 },
      { from: "Screening", to: "Interview", conversion_pct: 50 },
      { from: "Interview", to: "Selected", conversion_pct: 0 },
    ]);
  });
});
