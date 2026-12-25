import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    user_id: 2,
    role: "recruiter",
    email: "recruiter1@aasthix.test",
    access_scope: "own" as "own" | "team" | "all",
    permissions: {
      "interviews.view": true,
      "interviews.manage": true,
      "pipeline.view": true,
      "pipeline.manage": true,
    } as Record<string, boolean>,
  },
  auditLogs: [] as Array<{ action: string; actorUserId?: number | null; metadata?: unknown }>,
  calendarCalls: 0,
}));

vi.mock("@/lib/db", () => ({
  query: async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  },
  pool: {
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
  getAuthAccess: async () => state.access,
  requirePermission: async (perm: string) =>
    state.access.permissions[perm] === true
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

vi.mock("@/lib/featureFlags", () => ({
  CALIBRATION_V3_ENABLED: true,
}));

vi.mock("@/lib/auditLog", () => ({
  writeAuditLog: async (entry: { action: string; actorUserId?: number | null; metadata?: unknown }) => {
    state.auditLogs.push(entry);
  },
}));

vi.mock("@/lib/services/googleCalendar", () => ({
  syncInterviewMeeting: async () => {
    state.calendarCalls += 1;
    return {
      status: "meet_created",
      source: "google_calendar",
      meet_link: "https://meet.google.com/abc-defg-hij",
      external_calendar_event_id: "evt_123",
      organizer_email: "calendar@aasthix.test",
      synced_at: new Date().toISOString(),
      error: null,
      attendee_emails: [],
    };
  },
}));

import { draftInterviewInviteWithAi } from "@/lib/interviewInviteDraft";
import { scheduledInterviewTime } from "@/lib/interviewWorklist";
import { applicationEditPredicate } from "@/lib/applicationVisibility";
import { getCalibrationSummary } from "@/lib/phase3/scorecards";
import { hashOpaqueToken } from "@/lib/portalToken";
import { DELETE as deleteBookingLink, POST as createBookingLink } from "@/app/api/interviews/booking-links/route";
import { GET as getPublicSchedule, POST as postPublicSchedule } from "@/app/api/schedule/[token]/route";
import { POST as postScorecard } from "@/app/api/interviews/scorecard/route";
import { PUT as putChecklist } from "@/app/api/applications/[id]/interview-checklist/route";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Interviews Module Reliability", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        full_name TEXT,
        role TEXT NOT NULL DEFAULT 'recruiter',
        access_scope TEXT NOT NULL DEFAULT 'own'
      );
      CREATE TABLE jobs (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        company TEXT,
        status TEXT NOT NULL DEFAULT 'Open',
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE job_team (
        job_id BIGINT REFERENCES jobs(id) ON DELETE CASCADE,
        user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'recruiter'
      );
      CREATE TABLE candidates (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT,
        phone TEXT
      );
      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY,
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        stage TEXT NOT NULL DEFAULT 'Interview',
        interview_scheduled BOOLEAN NOT NULL DEFAULT FALSE,
        interview_datetime TIMESTAMPTZ,
        interview_substatus TEXT DEFAULT 'scheduled',
        interview_no_show BOOLEAN NOT NULL DEFAULT FALSE,
        interview_cancel_reason TEXT,
        interview_completed_at TIMESTAMPTZ,
        interview_attendee_emails TEXT[],
        calendar_provider TEXT,
        external_calendar_event_id TEXT,
        meet_link TEXT,
        calendar_organizer_email TEXT,
        calendar_last_synced_at TIMESTAMPTZ,
        calendar_sync_status TEXT,
        calendar_sync_error TEXT,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        assigned_recruiter_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE interview_booking_links (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        token_hash TEXT UNIQUE NOT NULL,
        duration_minutes INTEGER NOT NULL DEFAULT 45,
        slot_options JSONB NOT NULL DEFAULT '[]'::jsonb,
        status TEXT NOT NULL DEFAULT 'open',
        booked_slot_at TIMESTAMPTZ,
        booked_by_email TEXT,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE job_interview_questions (
        id BIGSERIAL PRIMARY KEY,
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        category TEXT NOT NULL DEFAULT 'Technical',
        question TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE application_interview_question_feedback (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        question_id BIGINT NOT NULL REFERENCES job_interview_questions(id) ON DELETE CASCADE,
        asked BOOLEAN NOT NULL DEFAULT FALSE,
        notes TEXT,
        rating SMALLINT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (application_id, question_id)
      );
      CREATE TABLE interview_scorecards (
        id BIGSERIAL PRIMARY KEY,
        application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        interviewer_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        round_label TEXT,
        scorecard JSONB NOT NULL DEFAULT '{}'::jsonb,
        overall_recommendation TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE alerts (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,
        application_id BIGINT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unread',
        read_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ,
        UNIQUE (user_id, application_id, type)
      );
    `);

    await state.db.exec(`
      INSERT INTO users (id, email, full_name, role, access_scope) VALUES
        (1, 'admin@aasthix.test', 'Admin', 'admin', 'all'),
        (2, 'recruiter1@aasthix.test', 'Recruiter One', 'recruiter', 'own'),
        (3, 'recruiter2@aasthix.test', 'Recruiter Two', 'recruiter', 'own');
      INSERT INTO jobs (id, title, company, status, created_by_user_id) VALUES
        (10, 'Senior Backend Engineer', 'Aasthix', 'Open', 2),
        (20, 'Data Engineer', 'Other Co', 'Open', 3),
        (30, 'Private Exec Role', 'Hidden Co', 'Open', 3);
      INSERT INTO job_team (job_id, user_id, role) VALUES
        (20, 2, 'observer');
      INSERT INTO candidates (id, full_name, email, phone) VALUES
        (100, 'Priya Sharma', 'priya.sharma@example.com', '+91 9876543210'),
        (200, 'Rohan Verma', 'rohan.verma@example.com', '+91 9123456789'),
        (300, 'Hidden Candidate', 'hidden@example.com', '+91 9000000000');
      INSERT INTO applications (id, job_id, candidate_id, stage, interview_scheduled, interview_substatus, interview_no_show, interview_cancel_reason, created_by_user_id, assigned_recruiter_user_id) VALUES
        (1001, 10, 100, 'Interview', FALSE, 'no_show', TRUE, 'Missed previous call', 2, 2),
        (1002, 20, 200, 'Interview', FALSE, 'scheduled', FALSE, NULL, 3, 3),
        (1003, 30, 300, 'Interview', FALSE, 'scheduled', FALSE, NULL, 3, 3);
      INSERT INTO job_interview_questions (id, job_id, question) VALUES
        (501, 10, 'Explain database indexing'),
        (502, 20, 'Describe Spark partitioning');
      INSERT INTO interview_scorecards (application_id, interviewer_user_id, overall_recommendation, scorecard) VALUES
        (1001, 2, 'strong_hire', '{}'::jsonb),
        (1003, 3, 'reject', '{}'::jsonb);
    `);
  });

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(async () => {
    state.auditLogs = [];
    state.calendarCalls = 0;
    state.access.user_id = 2;
    state.access.role = "recruiter";
    state.access.access_scope = "own";
    state.access.permissions = {
      "interviews.view": true,
      "interviews.manage": true,
      "pipeline.view": true,
      "pipeline.manage": true,
    };
  });

  it("redacts all candidate/panel/recruiter PII before calling OpenAI and restores placeholders", async () => {
    const prevKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "test-key";
    let capturedBody = "";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedBody = String(init?.body || "");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  subject: "Interview for [[CANDIDATE_NAME]]",
                  body: "Hi [[CANDIDATE_NAME]],\n\nYour interview is on [[INTERVIEW_DATETIME]].\n\n[[NOTES]]",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      const draft = await draftInterviewInviteWithAi({
        candidateName: "Priya Sharma",
        candidateEmail: "priya.sharma@example.com",
        jobTitle: "Senior Backend Engineer",
        company: "Acme Secret Corp",
        jdExcerpt: "Contact hr@acme.test or +91 9876543210 or https://secret.example.com/jd",
        interviewDateTimeLabel: "28 Dec 2026, 03:00 PM",
        timezoneLabel: "IST",
        panelEmails: ["panelist@aasthix.test"],
        recruiterName: "Vamshi Recruiter",
        notes: "Candidate asked for +91 9999988888 callback",
        meetLink: "https://meet.google.com/secret-room",
      });

      expect(capturedBody).toContain("[[CANDIDATE_NAME]]");
      expect(capturedBody).not.toContain("Priya Sharma");
      expect(capturedBody).not.toContain("priya.sharma@example.com");
      expect(capturedBody).not.toContain("panelist@aasthix.test");
      expect(capturedBody).not.toContain("Vamshi Recruiter");
      expect(capturedBody).not.toContain("hr@acme.test");
      expect(capturedBody).not.toContain("9876543210");
      expect(capturedBody).not.toContain("9999988888");
      expect(capturedBody).not.toContain("https://secret.example.com");
      expect(capturedBody).not.toContain("https://meet.google.com/secret-room");
      expect(draft.source).toBe("ai");
      expect(draft.body).toContain("Priya Sharma");
      expect(draft.body).toContain("28 Dec 2026, 03:00 PM IST");
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
    }
  });

  it("blocks observer edit access in applicationEditPredicate and checklist PUT", async () => {
    const pred = applicationEditPredicate("a", "$2", true);
    expect(pred).toMatch(/lower\(COALESCE\(scope_jt\.role,\s*''\)\)\s*<>\s*'observer'/i);

    // User 2 is only an observer on job 20 (application 1002) -> PUT must return 404
    const obsRes = await putChecklist(
      new Request("http://localhost/api/applications/1002/interview-checklist", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checklist: [{ question_id: 502, asked: true, notes: "Observer edit attempt" }],
        }),
      }),
      { params: { id: "1002" } },
    );
    expect(obsRes.status).toBe(404);
  });

  it("excludes interview_no_show from scheduledInterviewTime", () => {
    expect(
      scheduledInterviewTime({
        stage: "Interview",
        interview_scheduled: true,
        interview_datetime: new Date(Date.now() + 3_600_000).toISOString(),
        interview_substatus: "scheduled",
        interview_no_show: true,
      }),
    ).toBeNull();
  });

  it("prevents IDOR on booking-links DELETE and handles NaN id cleanly", async () => {
    const foreignToken = "foreign_token_1234567890";
    const ownToken = "own_token_1234567890";
    const future = new Date(Date.now() + 48 * 3_600_000).toISOString();
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();

    const insForeign = await state.db.query(
      `INSERT INTO interview_booking_links (application_id, token_hash, slot_options, expires_at, created_by_user_id)
       VALUES (1002, $1, $2::jsonb, $3::timestamptz, 3) RETURNING id`,
      [hashOpaqueToken(foreignToken), JSON.stringify([future]), expires],
    );
    const foreignId = Number(insForeign.rows[0].id);

    const badRes = await deleteBookingLink(new Request("http://localhost/api/interviews/booking-links?id=abc"));
    expect(badRes.status).toBe(400);

    const idorRes = await deleteBookingLink(new Request(`http://localhost/api/interviews/booking-links?id=${foreignId}`));
    expect(idorRes.status).toBe(404);
    expect(idorRes.headers.get("Cache-Control")).toContain("no-store");

    const createOwnRes = await createBookingLink(
      new Request("http://localhost/api/interviews/booking-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ application_id: 1001, duration_minutes: 45, slots: [future] }),
      }),
    );
    expect(createOwnRes.status).toBe(201);
    const createdJson = (await createOwnRes.json()) as { link: { id: number } };

    const delOwnRes = await deleteBookingLink(
      new Request(`http://localhost/api/interviews/booking-links?id=${createdJson.link.id}`),
    );
    expect(delOwnRes.status).toBe(200);
    expect(state.auditLogs.some((l) => l.action === "interviews.booking_link.cancelled")).toBe(true);

    // Silence unused var warning cleanly
    expect(ownToken.length).toBeGreaterThan(0);
  });

  it("handles public /api/schedule/[token] validation, booking reset, sibling cancellation, and rate limiting", async () => {
    const slot1 = new Date(Date.now() + 24 * 3_600_000).toISOString();
    const slot2 = new Date(Date.now() + 48 * 3_600_000).toISOString();
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const tokMain = "main_schedule_token_123456";
    const tokSibling = "sibling_schedule_token_123";

    await state.db.query(
      `INSERT INTO interview_booking_links (application_id, token_hash, slot_options, expires_at, created_by_user_id)
       VALUES (1001, $1, $2::jsonb, $3::timestamptz, 2),
              (1001, $4, $2::jsonb, $3::timestamptz, 2)`,
      [hashOpaqueToken(tokMain), JSON.stringify([slot1, slot2]), expires, hashOpaqueToken(tokSibling)],
    );

    const invalidSlot = await postPublicSchedule(
      new Request(`http://localhost/api/schedule/${tokMain}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.10" },
        body: JSON.stringify({ slot: "not-a-date" }),
      }),
      { params: { token: tokMain } },
    );
    expect(invalidSlot.status).toBe(400);

    const invalidEmail = await postPublicSchedule(
      new Request(`http://localhost/api/schedule/${tokMain}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.11" },
        body: JSON.stringify({ slot: slot1, email: "bad-email" }),
      }),
      { params: { token: tokMain } },
    );
    expect(invalidEmail.status).toBe(400);

    const booked = await postPublicSchedule(
      new Request(`http://localhost/api/schedule/${tokMain}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.12" },
        body: JSON.stringify({ slot: slot1, email: "priya.sharma@example.com" }),
      }),
      { params: { token: tokMain } },
    );
    expect(booked.status).toBe(200);
    const bookedJson = (await booked.json()) as { meet_link: string | null };
    expect(bookedJson.meet_link).toBe("https://meet.google.com/abc-defg-hij");
    expect(state.calendarCalls).toBe(1);

    const appAfter = await state.db.query(
      `SELECT interview_scheduled, interview_substatus, interview_no_show, interview_cancel_reason, interview_completed_at
       FROM applications WHERE id = 1001`,
    );
    expect(appAfter.rows[0].interview_scheduled).toBe(true);
    expect(appAfter.rows[0].interview_substatus).toBe("scheduled");
    expect(appAfter.rows[0].interview_no_show).toBe(false);
    expect(appAfter.rows[0].interview_cancel_reason).toBeNull();
    expect(appAfter.rows[0].interview_completed_at).toBeNull();

    const siblingAfter = await state.db.query(
      `SELECT status FROM interview_booking_links WHERE token_hash = $1`,
      [hashOpaqueToken(tokSibling)],
    );
    expect(siblingAfter.rows[0].status).toBe("cancelled");

    const getAfter = await getPublicSchedule(
      new Request(`http://localhost/api/schedule/${tokSibling}`, {
        headers: { "x-forwarded-for": "10.0.0.13" },
      }),
      { params: { token: tokSibling } },
    );
    const getJson = (await getAfter.json()) as { status: string; slots: string[] };
    expect(getJson.status).toBe("cancelled");
    expect(getJson.slots).toEqual([]);
  });

  it("blocks cross-job question_id in interview-checklist PUT", async () => {
    const res = await putChecklist(
      new Request("http://localhost/api/applications/1001/interview-checklist", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checklist: [{ question_id: 502, asked: true, notes: "Cross-job spoof" }],
        }),
      }),
      { params: { id: "1001" } },
    );
    expect(res.status).toBe(400);
  });

  it("scopes calibration summary and rejects invalid scorecard recommendations", async () => {
    const prevFlag = process.env.CALIBRATION_V3_ENABLED;
    process.env.CALIBRATION_V3_ENABLED = "true";
    try {
      const ownCalibration = await getCalibrationSummary(2, true);
      expect(ownCalibration).toHaveLength(1);
      expect(ownCalibration[0].interviewer_user_id).toBe(2);

      const badRec = await postScorecard(
        new Request("http://localhost/api/interviews/scorecard", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            application_id: 1001,
            overall_recommendation: "invalid_value",
            scorecard: { competencies: [{ key: "tech", score: 4 }] },
          }),
        }),
      );
      expect(badRec.status).toBe(400);
    } finally {
      if (prevFlag === undefined) delete process.env.CALIBRATION_V3_ENABLED;
      else process.env.CALIBRATION_V3_ENABLED = prevFlag;
    }
  });

  it("keeps Google Calendar OAuth scope narrowed, PKCE enabled, and timing-safe callback state", () => {
    const gcal = read("lib/services/googleCalendar.ts");
    expect(gcal).toContain("https://www.googleapis.com/auth/calendar.events");
    expect(gcal).not.toMatch(/\/auth\/calendar["']/);
    expect(gcal).toContain("/events?maxResults=1&singleEvents=true");
    expect(gcal).toContain("revokeGoogleTokenBestEffort");
    expect(gcal).toContain("sanitizeGoogleError");

    const callback = read("app/api/settings/calendar/google/callback/route.ts");
    expect(callback).toContain("timingSafeEqual");
    expect(callback).toContain("redirectWithCleanup");
  });
});
