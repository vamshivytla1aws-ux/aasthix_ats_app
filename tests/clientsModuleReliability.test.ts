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
      "vendors.view": true,
      "vendors.manage": true,
      "jobs.view": true,
      "alerts.view": true,
    } as Record<string, boolean>,
  },
  sentEmails: [] as Array<{ to: string[]; subject: string; text?: string }>,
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
    state.access.permissions[perm] === true
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

vi.mock("@/lib/sendEmail", () => ({
  sendEmailMessage: async (opts: { to: string[]; subject: string; text?: string }) => {
    state.sentEmails.push(opts);
    return { sent: true as const, provider: "resend" as const, messageId: "msg_test_1" };
  },
}));

import { GET as listClients, POST as createClient } from "@/app/api/clients/route";
import { GET as getClient, PUT as putClient, DELETE as deleteClient } from "@/app/api/clients/[id]/route";
import {
  GET as listPlacements,
  POST as createPlacement,
  PATCH as patchPlacement,
  DELETE as deletePlacement,
} from "@/app/api/clients/[id]/placements/route";
import {
  POST as createPortalInvite,
  DELETE as revokePortalInvite,
} from "@/app/api/clients/[id]/portal/route";
import {
  GET as getPublicPortal,
  POST as postPublicPortalFeedback,
} from "@/app/api/client-portal/[token]/route";
import { POST as runRenewalAlerts } from "@/app/api/clients/renewal-alerts/run/route";
import { runClientRenewalEmails } from "@/lib/runClientRenewalEmails";

async function seedSchema(db: PGlite) {
  await db.exec(`
    CREATE TABLE users (
      id BIGSERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      full_name TEXT,
      role TEXT NOT NULL DEFAULT 'recruiter',
      access_scope TEXT NOT NULL DEFAULT 'own',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      employment_status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE vendors (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      industry TEXT,
      service_type TEXT,
      website TEXT,
      website_url TEXT,
      address TEXT,
      commercials TEXT,
      invoice_days TEXT,
      invoice_agreement BOOLEAN NOT NULL DEFAULT FALSE,
      agreement_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      status TEXT NOT NULL DEFAULT 'Active',
      remarks TEXT,
      agreement_start_date DATE,
      agreement_end_date DATE,
      renewal_notice_days INT NOT NULL DEFAULT 30,
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE client_contacts (
      id BIGSERIAL PRIMARY KEY,
      client_id BIGINT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      designation TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE jobs (
      id BIGSERIAL PRIMARY KEY,
      vendor_id BIGINT REFERENCES vendors(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      company TEXT,
      location TEXT,
      status TEXT NOT NULL DEFAULT 'Open',
      employment_type TEXT DEFAULT 'Full Time',
      open_positions INT DEFAULT 1,
      description TEXT,
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE job_team (
      job_id BIGINT REFERENCES jobs(id) ON DELETE CASCADE,
      user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
      role TEXT DEFAULT 'recruiter'
    );
    CREATE TABLE candidates (
      id BIGSERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      location TEXT,
      skills TEXT,
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE TABLE applications (
      id BIGSERIAL PRIMARY KEY,
      job_id BIGINT REFERENCES jobs(id) ON DELETE CASCADE,
      candidate_id BIGINT REFERENCES candidates(id) ON DELETE CASCADE,
      stage TEXT NOT NULL DEFAULT 'Applied',
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      assigned_recruiter_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE placement_fees (
      id BIGSERIAL PRIMARY KEY,
      client_id BIGINT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
      job_id BIGINT REFERENCES jobs(id) ON DELETE SET NULL,
      candidate_id BIGINT REFERENCES candidates(id) ON DELETE SET NULL,
      application_id BIGINT REFERENCES applications(id) ON DELETE SET NULL,
      invoice_number TEXT,
      amount_inr NUMERIC(14,2) NOT NULL CHECK (amount_inr >= 0),
      currency TEXT NOT NULL DEFAULT 'INR',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'invoiced', 'paid', 'cancelled')),
      due_date DATE,
      paid_at TIMESTAMPTZ,
      notes TEXT,
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE client_portal_invites (
      id BIGSERIAL PRIMARY KEY,
      client_id BIGINT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT 'Hiring Manager Review',
      token_hash TEXT NOT NULL UNIQUE,
      created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE client_portal_feedback (
      id BIGSERIAL PRIMARY KEY,
      invite_id BIGINT NOT NULL REFERENCES client_portal_invites(id) ON DELETE CASCADE,
      application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      decision TEXT NOT NULL CHECK (decision IN ('shortlist', 'hold', 'reject')),
      comment TEXT,
      reviewer_name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (invite_id, application_id)
    );
    CREATE TABLE client_renewal_alerts (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id BIGINT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
      agreement_end_date DATE NOT NULL,
      notice_days INT NOT NULL DEFAULT 30,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unread',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ,
      CONSTRAINT client_renewal_alerts_unique UNIQUE (user_id, client_id, agreement_end_date)
    );
    CREATE TABLE client_renewal_email_sent (
      id BIGSERIAL PRIMARY KEY,
      client_id BIGINT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
      agreement_end_date DATE NOT NULL,
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT client_renewal_email_sent_unique UNIQUE (client_id, agreement_end_date)
    );
    CREATE TABLE app_audit_events (
      id BIGSERIAL PRIMARY KEY,
      actor_user_id BIGINT,
      action TEXT NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function isoPlusDays(days: number): string {
  const dt = new Date();
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

describe("Clients Module Batch 1 Reliability & Security", () => {
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    state.db = new PGlite();
    await seedSchema(state.db);
  });

  afterAll(async () => {
    process.env = savedEnv;
    await state.db.close();
  });

  beforeEach(async () => {
    process.env = { ...savedEnv };
    state.sentEmails = [];
    state.access = {
      user_id: 2,
      role: "recruiter",
      email: "r1@example.test",
      access_scope: "own",
      permissions: {
        "vendors.view": true,
        "vendors.manage": true,
        "jobs.view": true,
        "alerts.view": true,
      },
    };
    await state.db.exec(`
      TRUNCATE client_portal_feedback, client_portal_invites, placement_fees,
               client_renewal_email_sent, client_renewal_alerts, app_audit_events,
               applications, job_team, jobs, candidates, client_contacts, vendors, users
      RESTART IDENTITY CASCADE;
    `);
    await state.db.exec(`
      INSERT INTO users (id, email, full_name, role, access_scope) VALUES
        (1, 'admin@example.test', 'Admin User', 'workspace_owner', 'all'),
        (2, 'r1@example.test', 'Recruiter One', 'recruiter', 'own'),
        (3, 'r2@example.test', 'Recruiter Two', 'recruiter', 'own');

      INSERT INTO vendors (id, name, industry, service_type, status, agreement_enabled, invoice_agreement, agreement_start_date, agreement_end_date, renewal_notice_days, created_by_user_id) VALUES
        (10, 'Alpha Cloud', 'SaaS', 'Contract', 'Active', TRUE, TRUE, '${isoPlusDays(-100)}', '${isoPlusDays(10)}', 30, 2),
        (20, 'Beta Fin', 'Fintech', 'Permanent', 'Active', TRUE, TRUE, '${isoPlusDays(-200)}', '${isoPlusDays(-5)}', 30, 3),
        (30, 'Gamma Disabled', 'Retail', 'Contract', 'Inactive', FALSE, FALSE, NULL, '${isoPlusDays(5)}', 30, 2);

      INSERT INTO client_contacts (id, client_id, name, email, phone, designation) VALUES
        (101, 10, 'Priya Nair', 'priya@alpha.example', '+919800000101', 'Head of TA'),
        (102, 20, 'Vikram Rao', 'vikram@beta.example', '+919800000202', 'VP Eng');

      INSERT INTO jobs (id, vendor_id, title, company, location, status, created_by_user_id) VALUES
        (100, 10, 'Backend Engineer', 'Alpha Cloud', 'Hyderabad', 'Open', 2),
        (101, 10, 'Legacy Role', 'Alpha Cloud', 'Hyderabad', 'Closed', 2),
        (200, 20, 'Data Lead', 'Beta Fin', 'Bengaluru', 'Open', 3);

      INSERT INTO candidates (id, full_name, email, phone, location, skills, created_by_user_id) VALUES
        (500, 'Ananya Rao', 'ananya@mail.example', '9999900001', 'Hyderabad', 'Node.js, Postgres', 2),
        (501, 'Rejected Person', 'rej@mail.example', '9999900002', 'Pune', 'Java', 2),
        (502, 'Other Recruiter Cand', 'other@mail.example', '9999900003', 'Delhi', 'Go', 3);

      INSERT INTO applications (id, job_id, candidate_id, stage, created_by_user_id, assigned_recruiter_user_id) VALUES
        (700, 100, 500, 'Interview', 2, 2),
        (701, 100, 501, 'Rejected', 2, 2),
        (702, 101, 500, 'Applied', 2, 2),
        (703, 200, 502, 'Screening', 3, 3);

      INSERT INTO placement_fees (id, client_id, job_id, candidate_id, application_id, invoice_number, amount_inr, status, created_by_user_id) VALUES
        (900, 10, 100, 500, 700, 'INV-001', 150000, 'paid', 2),
        (901, 10, 100, 500, 700, 'INV-002', 80000, 'invoiced', 2);

      SELECT setval('vendors_id_seq', 100);
      SELECT setval('client_contacts_id_seq', 200);
      SELECT setval('placement_fees_id_seq', 1000);
      SELECT setval('client_portal_invites_id_seq', 50);
    `);
  });

  it("enriches GET /api/clients with counts, fees, owner_name, can_edit, filters, and X-Total-Count", async () => {
    const res = await listClients(new Request("http://test/api/clients?sort=jobs"));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Total-Count")).toBe("3");
    const rows = (await res.json()) as any[];
    expect(rows.length).toBe(3);

    const alpha = rows.find((r) => Number(r.id) === 10);
    expect(alpha.owner_name).toBe("Recruiter One");
    expect(alpha.job_count).toBe(2);
    expect(alpha.open_job_count).toBe(1);
    expect(alpha.application_count).toBe(3);
    expect(alpha.paid_fees_inr).toBe(150000);
    expect(alpha.pending_fees_inr).toBe(80000);
    expect(alpha.can_edit).toBe(true);
    expect(alpha.agreement_status).toBe("warning");

    // Own-scope recruiter sees teammate's client read-only locked
    const beta = rows.find((r) => Number(r.id) === 20);
    expect(beta).toBeTruthy();
    expect(beta.can_edit).toBe(false);
    expect(beta.agreement_status).toBe("expired");

    // Search by SPOC email + pagination
    const qRes = await listClients(new Request("http://test/api/clients?q=priya@alpha.example&page=1&limit=1"));
    expect(qRes.headers.get("X-Total-Count")).toBe("1");
    expect(qRes.headers.get("X-Page")).toBe("1");
    const qRows = (await qRes.json()) as any[];
    expect(qRows[0].name).toBe("Alpha Cloud");
  });

  it("validates POST/PUT /api/clients and preserves existing client_contacts IDs on update", async () => {
    const badDate = await createClient(
      new Request("http://test/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bad Dates Co",
          agreement_enabled: true,
          agreement_start_date: "2027-02-01",
          agreement_end_date: "2027-01-01",
        }),
      })
    );
    expect(badDate.status).toBe(400);

    const badUrl = await createClient(
      new Request("http://test/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bad Url Co", website: "javascript:alert(1)" }),
      })
    );
    expect(badUrl.status).toBe(400);

    const badStatus = await createClient(
      new Request("http://test/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bad Status Co", status: "Deleted" }),
      })
    );
    expect(badStatus.status).toBe(400);

    const badEmail = await createClient(
      new Request("http://test/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bad Email Co",
          contacts: [{ name: "Sam", email: "not-an-email" }],
        }),
      })
    );
    expect(badEmail.status).toBe(400);

    // Cross-recruiter PUT rejected with 403
    const lockedPut = await putClient(
      new Request("http://test/api/clients/20", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Hijacked" }),
      }),
      { params: { id: "20" } }
    );
    expect(lockedPut.status).toBe(403);

    // Update preserves contact ID 101 and inserts a new contact
    const updRes = await putClient(
      new Request("http://test/api/clients/10", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Alpha Cloud Updated",
          contacts: [
            { id: 101, name: "Priya Nair-Updated", email: "priya@alpha.example", designation: "VP TA" },
            { name: "Arjun Mehta", email: "arjun@alpha.example", designation: "Eng Director" },
          ],
        }),
      }),
      { params: { id: "10" } }
    );
    expect(updRes.status).toBe(200);
    const updBody = (await updRes.json()) as any;
    expect(updBody.contacts.length).toBe(2);
    expect(updBody.contacts.some((c: any) => Number(c.id) === 101 && c.designation === "VP TA")).toBe(true);
  });

  it("returns candidate full_name aliases on GET /api/clients/[id] and guards DELETE with 409", async () => {
    const det = await getClient(new Request("http://test/api/clients/10"), { params: { id: "10" } });
    expect(det.status).toBe(200);
    const detBody = (await det.json()) as any;
    expect(detBody.candidates_applied[0].candidate_full_name).toBeTruthy();
    expect(detBody.candidates_applied[0].full_name).toBe(detBody.candidates_applied[0].candidate_full_name);
    expect(detBody.linked_counts.open_jobs).toBe(1);
    expect(detBody.linked_counts.unpaid_fees).toBe(1);

    // Client 10 has open job & unpaid fee -> 409
    const blocked = await deleteClient(new Request("http://test/api/clients/10", { method: "DELETE" }), {
      params: { id: "10" },
    });
    expect(blocked.status).toBe(409);

    // Client 30 has no open jobs or unpaid fees -> 200 + audit
    const okDel = await deleteClient(new Request("http://test/api/clients/30", { method: "DELETE" }), {
      params: { id: "30" },
    });
    expect(okDel.status).toBe(200);
    const audits = await state.db.query(`SELECT action FROM app_audit_events WHERE action = 'client.deleted'`);
    expect(audits.rows.length).toBe(1);
  });

  it("blocks foreign IDs and missing deletes on placement_fees and audits updates/deletes", async () => {
    // Foreign job_id belonging to client 20
    const foreignJob = await createPlacement(
      new Request("http://test/api/clients/10/placements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: 200, amount_inr: 50000 }),
      }),
      { params: { id: "10" } }
    );
    expect(foreignJob.status).toBe(400);

    // Inaccessible candidate belonging to recruiter 3
    const foreignCand = await createPlacement(
      new Request("http://test/api/clients/10/placements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_id: 502, amount_inr: 50000 }),
      }),
      { params: { id: "10" } }
    );
    expect(foreignCand.status).toBe(400);

    // Huge invalid amount
    const hugeAmt = await createPlacement(
      new Request("http://test/api/clients/10/placements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount_inr: 999999999999 }),
      }),
      { params: { id: "10" } }
    );
    expect(hugeAmt.status).toBe(400);

    // PATCH can update and clear invoice_number
    const patched = await patchPlacement(
      new Request("http://test/api/clients/10/placements", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fee_id: 901, status: "paid", invoice_number: "INV-002-REV" }),
      }),
      { params: { id: "10" } }
    );
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as any).fee.invoice_number).toBe("INV-002-REV");

    // DELETE missing returns 404
    const missingDel = await deletePlacement(
      new Request("http://test/api/clients/10/placements?fee_id=99999", { method: "DELETE" }),
      { params: { id: "10" } }
    );
    expect(missingDel.status).toBe(404);

    // Existing fee DELETE succeeds + audit
    const okDel = await deletePlacement(
      new Request("http://test/api/clients/10/placements?fee_id=901", { method: "DELETE" }),
      { params: { id: "10" } }
    );
    expect(okDel.status).toBe(200);

    const listRes = await listPlacements(new Request("http://test/api/clients/10/placements"), {
      params: { id: "10" },
    });
    expect(((await listRes.json()) as any).fees.length).toBe(1);

    const audits = await state.db.query(
      `SELECT action FROM app_audit_events WHERE action IN ('client.placement_fee.updated', 'client.placement_fee.deleted')`
    );
    expect(audits.rows.length).toBe(2);
  });

  it("filters external client portal to active jobs/stages, masks PII, audits revoke, and rate-limits", async () => {
    const invRes = await createPortalInvite(
      new Request("http://test/api/clients/10/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "HM Review", expires_days: 7 }),
      }),
      { params: { id: "10" } }
    );
    expect(invRes.status).toBe(201);
    const { token, invite } = (await invRes.json()) as any;

    const pubRes = await getPublicPortal(
      new Request(`http://test/api/client-portal/${token}`, { headers: { "x-forwarded-for": "10.0.0.1" } }),
      { params: { token } }
    );
    expect(pubRes.status).toBe(200);
    const pubData = (await pubRes.json()) as any;
    expect(pubData.privacy_mode).toBe("masked");
    expect(pubData.jobs.length).toBe(1);
    expect(pubData.jobs[0].id).toBe(100);
    expect(pubData.submissions.length).toBe(1);
    expect(pubData.submissions[0].application_id).toBe(700);
    expect(pubData.submissions[0].candidate_name).toBe("Candidate #500");
    expect(JSON.stringify(pubData)).not.toContain("Ananya Rao");

    // Feedback on Rejected application 701 must fail closed with 404
    const rejFb = await postPublicPortalFeedback(
      new Request(`http://test/api/client-portal/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.2" },
        body: JSON.stringify({ application_id: 701, decision: "shortlist" }),
      }),
      { params: { token } }
    );
    expect(rejFb.status).toBe(404);

    // Rate limit GET after 60 requests from same IP
    let hit429 = false;
    for (let i = 0; i < 65; i++) {
      const r = await getPublicPortal(
        new Request(`http://test/api/client-portal/${token}`, { headers: { "x-forwarded-for": "10.0.0.9" } }),
        { params: { token } }
      );
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    // Missing invite revoke returns 404
    const badRevoke = await revokePortalInvite(
      new Request("http://test/api/clients/10/portal?invite_id=9999", { method: "DELETE" }),
      { params: { id: "10" } }
    );
    expect(badRevoke.status).toBe(404);

    // Real revoke returns 200 and invalidates public portal
    const okRevoke = await revokePortalInvite(
      new Request(`http://test/api/clients/10/portal?invite_id=${invite.id}`, { method: "DELETE" }),
      { params: { id: "10" } }
    );
    expect(okRevoke.status).toBe(200);
    const afterRevoke = await getPublicPortal(
      new Request(`http://test/api/client-portal/${token}`, { headers: { "x-forwarded-for": "10.0.0.3" } }),
      { params: { token } }
    );
    expect(afterRevoke.status).toBe(404);
  });

  it("enforces vendors.manage on renewal alerts, ignores disabled agreements, and formats expired accurately", async () => {
    state.access.permissions["vendors.manage"] = false;
    const forbidden = await runRenewalAlerts();
    expect(forbidden.status).toBe(403);

    state.access = {
      user_id: 1,
      role: "workspace_owner",
      email: "admin@example.test",
      access_scope: "all",
      permissions: { "vendors.view": true, "vendors.manage": true, "alerts.view": true },
    };
    const res = await runRenewalAlerts();
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.scanned).toBe(2); // Client 10 (due) + Client 20 (expired); Client 30 disabled ignored
    expect(body.created).toBe(2);

    const alerts = await state.db.query(`SELECT client_id, message FROM client_renewal_alerts ORDER BY client_id`);
    expect(alerts.rows[0].message).toContain("expiring in 10 day");
    expect(alerts.rows[1].message).toContain("expired 5 day");
  });

  it("skips renewal emails without CLIENT_RENEWAL_NOTIFY_EMAIL and supports Resend-only config", async () => {
    delete process.env.CLIENT_RENEWAL_NOTIFY_EMAIL;
    delete process.env.SMTP_HOST;
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;

    const noEmail = await runClientRenewalEmails();
    expect(noEmail.skipped).toBe(true);
    expect(noEmail.reason).toBe("notify_email_not_configured");

    process.env.CLIENT_RENEWAL_NOTIFY_EMAIL = "ops@example.test";
    const noProvider = await runClientRenewalEmails();
    expect(noProvider.skipped).toBe(true);
    expect(noProvider.reason).toBe("email_not_configured");

    process.env.RESEND_API_KEY = "re_test_key";
    process.env.RESEND_FROM_EMAIL = "alerts@example.test";
    const sent = await runClientRenewalEmails();
    expect(sent.due).toBe(1);
    expect(sent.sent).toBe(1);
    expect(state.sentEmails[0].to).toEqual(["ops@example.test"]);

    // Second run deduplicates
    const repeat = await runClientRenewalEmails();
    expect(repeat.due).toBe(0);
    expect(repeat.sent).toBe(0);
  });
});
