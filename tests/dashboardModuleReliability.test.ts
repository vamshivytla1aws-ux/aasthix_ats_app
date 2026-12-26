import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const state = vi.hoisted(() => ({
  db: null as any,
  access: {
    user_id: 2,
    role: "recruiter",
    email: "r1@example.test",
    access_scope: "own" as "own" | "team" | "all",
    permissions: {
      "dashboard.view": true,
      "jobs.view": true,
      "candidates.view": true,
      "pipeline.view": true,
      "interviews.view": true,
      "approvals.manage": true,
      "alerts.view": true,
      "vendors.view": false,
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

import { GET as getWorklist } from "@/app/api/dashboard/worklist/route";
import { GET as getSummary } from "@/app/api/dashboard/summary/route";
import { GET as getSla } from "@/app/api/dashboard/sla/route";
import { GET as searchGet } from "@/app/api/search/route";
import { GET as alertsGet } from "@/app/api/alerts/route";
import { resolveDefaultLandingPath } from "@/lib/defaultLandingPath";

describe("Home / Dashboard & Shell Reliability", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        full_name TEXT,
        role TEXT NOT NULL DEFAULT 'recruiter',
        access_scope TEXT NOT NULL DEFAULT 'own',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        employment_status TEXT NOT NULL DEFAULT 'active'
      );
      CREATE TABLE jobs (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        company TEXT,
        location TEXT,
        status TEXT NOT NULL DEFAULT 'Open',
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
        phone TEXT,
        location TEXT,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY,
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        stage TEXT NOT NULL DEFAULT 'Applied',
        source TEXT NOT NULL DEFAULT 'UI',
        interview_scheduled BOOLEAN NOT NULL DEFAULT FALSE,
        interview_datetime TIMESTAMPTZ,
        interview_substatus TEXT DEFAULT 'scheduled',
        interview_no_show BOOLEAN NOT NULL DEFAULT FALSE,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        assigned_recruiter_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE vendors (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        website TEXT,
        agreement_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE sla_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        stale_in_stage_days INTEGER NOT NULL DEFAULT 7,
        interview_overdue_hours INTEGER NOT NULL DEFAULT 2,
        updated_by_user_id BIGINT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE approval_requests (
        id BIGSERIAL PRIMARY KEY,
        job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        requester_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        approver_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        notes TEXT,
        decided_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE alerts (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        application_id BIGINT REFERENCES applications(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unread',
        read_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, application_id, type)
      );
      CREATE TABLE client_renewal_alerts (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id BIGINT REFERENCES vendors(id) ON DELETE CASCADE,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unread',
        read_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  });

  afterAll(async () => {
    await state.db.close();
  });

  beforeEach(async () => {
    state.access = {
      user_id: 2,
      role: "recruiter",
      email: "r1@example.test",
      access_scope: "own",
      permissions: {
        "dashboard.view": true,
        "jobs.view": true,
        "candidates.view": true,
        "pipeline.view": true,
        "interviews.view": true,
        "approvals.manage": true,
        "alerts.view": true,
        "vendors.view": false,
      },
    };
    await state.db.exec(`
      TRUNCATE client_renewal_alerts, alerts, approval_requests, sla_settings, vendors,
               applications, job_team, jobs, candidates, users
      RESTART IDENTITY CASCADE;

      INSERT INTO sla_settings (id, stale_in_stage_days, interview_overdue_hours) VALUES (1, 5, 2);

      INSERT INTO users (id, email, full_name, role, access_scope) VALUES
        (1, 'owner@example.test', 'Owner', 'workspace_owner', 'all'),
        (2, 'r1@example.test', 'Recruiter One', 'recruiter', 'own'),
        (3, 'r2@example.test', 'Recruiter Two', 'recruiter', 'own');

      INSERT INTO jobs (id, title, company, location, status, created_by_user_id) VALUES
        (10, 'Open Dev', 'Acme', 'Hyderabad', 'Open', 2),
        (11, 'Closed Role', 'Acme', 'Pune', 'Closed', 2),
        (12, 'Draft Role', 'Beta', 'Delhi', 'Draft', 2),
        (13, 'Pending Role', 'Beta', 'Delhi', 'Pending Approval', 2),
        (14, 'On Hold Role', 'Beta', 'Delhi', 'On Hold', 2),
        (15, 'Filled Role', 'Beta', 'Delhi', 'Filled', 2),
        (20, 'Other Recruiter Job', 'Gamma', 'Mumbai', 'Open', 3);

      INSERT INTO candidates (id, full_name, email, phone, location, created_by_user_id) VALUES
        (100, 'Alice Candidate', 'alice@example.test', '9999990001', 'Hyderabad', 2),
        (101, 'Bob NoShow', 'bob@example.test', '9999990002', 'Pune', 2),
        (102, 'Other Cand', 'other@example.test', '9999990003', 'Mumbai', 3);

      -- 1000: Open job, Interview overdue 4h AND updated 8d ago (counts ONCE in combined_at_risk!)
      -- 1001: Open job, Screening Failed updated 20d ago (MUST be excluded from aging/stale!)
      -- 1002: Closed job, Interview overdue 5h updated 20d ago (MUST be excluded from aging/stale/interview alerts!)
      -- 1003: Open job, no_show=TRUE interview overdue 3h (MUST be excluded from interview counts!)
      -- 1004: Open job, unknown stage 'ArchivedLegacy'
      -- 1005: Other recruiter's app (MUST be hidden from user 2!)
      -- 1006: Open job, upcoming interview in 20 mins
      INSERT INTO applications (id, job_id, candidate_id, stage, source, interview_scheduled, interview_datetime, interview_substatus, interview_no_show, created_by_user_id, assigned_recruiter_user_id, updated_at) VALUES
        (1000, 10, 100, 'Interview', 'UI', TRUE, NOW() - INTERVAL '4 hours', 'scheduled', FALSE, 2, 2, NOW() - INTERVAL '8 days'),
        (1001, 10, 100, 'Screening Failed', 'UI', FALSE, NULL, 'scheduled', FALSE, 2, 2, NOW() - INTERVAL '20 days'),
        (1002, 11, 100, 'Interview', 'UI', TRUE, NOW() - INTERVAL '5 hours', 'scheduled', FALSE, 2, 2, NOW() - INTERVAL '20 days'),
        (1003, 10, 101, 'Interview', 'UI', TRUE, NOW() - INTERVAL '3 hours', 'scheduled', TRUE, 2, 2, NOW() - INTERVAL '1 day'),
        (1004, 10, 100, 'ArchivedLegacy', 'UI', FALSE, NULL, 'scheduled', FALSE, 2, 2, NOW()),
        (1005, 20, 102, 'Interview', 'careers_portal', TRUE, NOW() + INTERVAL '15 minutes', 'scheduled', FALSE, 3, 3, NOW() - INTERVAL '10 days'),
        (1006, 10, 100, 'Interview', 'UI', TRUE, NOW() + INTERVAL '20 minutes', 'scheduled', FALSE, 2, 2, NOW());

      INSERT INTO vendors (id, name, website, created_by_user_id) VALUES
        (50, 'My Client', 'https://myclient.example', 2),
        (51, 'Other Client', 'https://other.example', 3);

      -- Approval 1: actionable for user 2 (requester 3, approver 2)
      -- Approval 2: self-requested by user 2 (MUST be excluded!)
      -- Approval 3: assigned to user 1 (MUST be excluded for non-admin user 2!)
      INSERT INTO approval_requests (id, job_id, requester_id, approver_id, status) VALUES
        (1, 20, 3, 2, 'pending'),
        (2, 13, 2, NULL, 'pending'),
        (3, 20, 3, 1, 'pending');

      -- Stale alert for out-of-scope app 1005 owned by user 2 (must NOT appear on read!)
      INSERT INTO alerts (user_id, application_id, type, message, status) VALUES
        (2, 1005, 'upcoming', 'Secret out of scope % alert', 'unread'),
        (2, 1000, 'careers_apply', 'Literal 100% match test', 'unread');
      INSERT INTO client_renewal_alerts (user_id, client_id, message, status) VALUES
        (2, 50, 'Renewal due soon', 'unread');
    `);
  });

  it("returns scoped, PII-free, SLA-aligned counts from /api/dashboard/worklist", async () => {
    const res = await getWorklist();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const body = (await res.json()) as any;
    expect(body.aging).toEqual({ allowed: true, count: 1, threshold_days: 5 }); // only app 1000 (not 1001 Screening Failed, 1002 Closed, 1005 other)
    expect(body.interviews.overdue_sla).toBe(1); // only 1000 (excludes 1002 closed, 1003 no_show, 1005 other)
    expect(body.interviews.awaiting_followup).toBe(1);
    expect(body.approvals.count).toBe(1);
    expect(body.approvals.items).toEqual([{ id: 1, job_id: 20, job_title: "Other Recruiter Job" }]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("alice@example.test");
    expect(serialized).not.toContain("9999990001");
  });

  it("returns full job breakdown and unknown_stage_count in /api/dashboard/summary and deduplicated risk in /api/dashboard/sla", async () => {
    const sumRes = await getSummary();
    expect(sumRes.status).toBe(200);
    expect(sumRes.headers.get("Cache-Control")).toContain("no-store");
    const sum = (await sumRes.json()) as any;
    expect(sum.jobs).toMatchObject({
      open: 1, closed: 1, draft: 1, pending_approval: 1, on_hold: 1, filled: 1, allowed: true,
    });
    expect(sum.applications.unknown_stage_count).toBe(1);
    expect(sum.applications.conversion_denominator).toBe("total_applications");

    const slaRes = await getSla();
    expect(slaRes.status).toBe(200);
    expect(slaRes.headers.get("Cache-Control")).toContain("no-store");
    const sla = (await slaRes.json()) as any;
    expect(sla.stale_days_threshold).toBe(5);
    expect(sla.stale_in_stage_over_days).toBe(1); // app 1000 only (1004 is fresh, 1001 is Screening Failed, 1002 is Closed)
    expect(sla.interview_overdue_after_hours).toBe(1); // app 1000 only (1003 is no_show)
    expect(sla.combined_at_risk).toBe(1); // deduplicated!
  });

  it("masks unauthorized names and respects explicit permission denials in /api/search", async () => {
    state.access.role = "admin";
    state.access.permissions = {
      "candidates.view": false,
      "jobs.view": false,
      "pipeline.view": true,
      "vendors.view": true,
    };
    const res = await searchGet(new Request("http://test/api/search?q=Alice&scope=all"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const body = (await res.json()) as any;
    expect(body.candidates).toEqual([]);
    expect(body.jobs).toEqual([]);
    expect(body.applications).toEqual([]); // Alice cannot be searched when candidates.view=false

    // Client search respects access_scope='own' (user 2 only sees id=50)
    const clientRes = await searchGet(new Request("http://test/api/search?q=Client&scope=clients"));
    const clientBody = (await clientRes.json()) as any;
    expect(clientBody.clients.map((c: any) => c.id)).toEqual([50]);
  });

  it("escapes LIKE wildcards, enforces read scope, and hides renewal alerts without vendors.view in /api/alerts", async () => {
    const res = await alertsGet(new Request("http://test/api/alerts?status=unread&q=100%25"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const body = (await res.json()) as any;
    expect(body.alerts.map((a: any) => a.message)).toEqual(["Literal 100% match test"]);
    expect(body.unreadCount).toBe(2); // 1000 careers_apply + 1006 upcoming (excludes out-of-scope 1005 & renewal alert without vendors.view)
  });

  it("keeps landing resolver fail-closed, recruiter unblocked, and HR Assistant CSV sanitized", () => {
    expect(resolveDefaultLandingPath("recruiter", {})).toBe("/dashboard");
    expect(resolveDefaultLandingPath("workspace_owner", {})).toBe("/dashboard");
    expect(resolveDefaultLandingPath("owner", {})).toBe("/dashboard");
    expect(resolveDefaultLandingPath("employee", {})).toBe("/hrms");
    expect(resolveDefaultLandingPath("hr", {})).toBe("/hrms");

    const boundary = fs.readFileSync(path.join(process.cwd(), "components/hrms/EmployeeWorkspaceBoundary.tsx"), "utf8");
    expect(boundary).toContain("RECRUITER_RESTRICTED_RULES");
    expect(boundary).not.toContain('prefix: "/candidates"');
    expect(boundary).not.toContain('prefix: "/jobs"');
    expect(boundary).not.toContain('prefix: "/pipeline"');

    const assistant = fs.readFileSync(path.join(process.cwd(), "components/hrAssistant/HrAssistantPanel.tsx"), "utf8");
    expect(assistant).toContain("csvSafeCell");
  });
});
