import { readFileSync } from "fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthAccess } from "@/lib/rbac";

const state = vi.hoisted(() => ({
  db: null as PGlite | null,
  access: null as AuthAccess | null,
  sentEmails: [] as Array<{ to: string[]; subject: string; text?: string; attachments?: Array<{ filename: string; content: Buffer }> }>,
}));

vi.mock("@/lib/db", () => {
  const query = async (sql: string, params?: unknown[]) => {
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  };
  return {
    query,
    pool: {
      connect: async () => ({ query, release() {} }),
    },
  };
});

vi.mock("@/lib/rbac", () => ({
  requirePermission: async (key: string) =>
    state.access?.permissions[key]
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Forbidden" },
}));

vi.mock("@/lib/auditLog", () => ({ writeAuditLog: vi.fn(async () => {}) }));
vi.mock("@/lib/sendEmail", () => ({
  sendEmailMessage: async (opts: { to: string[]; subject: string; text?: string; attachments?: Array<{ filename: string; content: Buffer }> }) => {
    state.sentEmails.push(opts);
    return { sent: true as const, provider: "resend" as const, messageId: "msg-1" };
  },
}));

import { POST as createOffer } from "@/app/api/offers/route";
import { POST as submitOffer } from "@/app/api/offers/[id]/submit/route";
import { POST as approveOffer } from "@/app/api/offers/[id]/approve/route";
import { POST as sendOffer } from "@/app/api/offers/[id]/send/route";
import { GET as downloadOfferPdf } from "@/app/api/offers/[id]/pdf/route";
import { GET as downloadCertificatePdf } from "@/app/api/offers/[id]/certificate/route";
import { GET as publicGetOffer, POST as publicPostOffer } from "@/app/api/public/offers/[token]/route";

const recruiter: AuthAccess = {
  user_id: 1,
  email: "recruiter@aasthix.com",
  role: "recruiter",
  access_scope: "own",
  permissions: { "pipeline.view": true, "pipeline.manage": true },
};
const hrApprover: AuthAccess = {
  user_id: 2,
  email: "hr@aasthix.com",
  role: "hr",
  access_scope: "all",
  permissions: { "pipeline.view": true, "pipeline.manage": true, "approvals.manage": true },
};
const owner: AuthAccess = {
  user_id: 3,
  email: "owner@aasthix.com",
  role: "workspace_owner",
  access_scope: "all",
  permissions: { "pipeline.view": true, "pipeline.manage": true, "approvals.manage": true, "settings.manage": true },
};

describe("Offer Management & E-Signature — Batch 2 full workflow", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE, full_name TEXT, role TEXT DEFAULT 'recruiter', access_scope TEXT DEFAULT 'own');
      CREATE TABLE candidates (id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, email TEXT, phone TEXT, created_by_user_id BIGINT);
      CREATE TABLE jobs (id BIGSERIAL PRIMARY KEY, title TEXT NOT NULL, company TEXT, location TEXT, employment_type TEXT DEFAULT 'Full Time', created_by_user_id BIGINT);
      CREATE TABLE job_team (job_id BIGINT, user_id BIGINT, role TEXT DEFAULT 'recruiter');
      CREATE TABLE applications (id BIGSERIAL PRIMARY KEY, candidate_id BIGINT, job_id BIGINT, stage TEXT DEFAULT 'Selected', created_by_user_id BIGINT, assigned_recruiter_user_id BIGINT);
      CREATE TABLE alerts (id BIGSERIAL PRIMARY KEY, user_id BIGINT, application_id BIGINT, type TEXT, message TEXT, status TEXT DEFAULT 'unread', UNIQUE (user_id, application_id, type));
      INSERT INTO users (email, full_name, role, access_scope) VALUES
        ('recruiter@aasthix.com', 'Recruiter One', 'recruiter', 'own'),
        ('hr@aasthix.com', 'HR Lead', 'hr', 'all'),
        ('owner@aasthix.com', 'Workspace Owner', 'workspace_owner', 'all');
      INSERT INTO candidates (full_name, email, created_by_user_id) VALUES ('Anchal Khandelwal', 'anchal@example.test', 1);
      INSERT INTO jobs (title, company, location, created_by_user_id) VALUES ('Software Development Engineer II', 'AASTHIX', 'Hyderabad', 1);
      INSERT INTO applications (candidate_id, job_id, stage, created_by_user_id, assigned_recruiter_user_id) VALUES (1, 1, 'Selected', 1, 1);
    `);
    await state.db.exec(readFileSync("migrations/0141_offer_management_and_esign.sql", "utf8"));
    await state.db.exec(readFileSync("migrations/0143_offer_letter_brand_and_breakup.sql", "utf8"));
    await state.db.exec(readFileSync("migrations/0144_internship_offer_letters.sql", "utf8"));
  }, 25_000);

  afterAll(async () => {
    await state.db?.close();
  });

  it("enforces create -> approval chain -> send block -> email PDF -> candidate view & sign -> re-sign block", async () => {
    // 1. Recruiter creates draft offer with 2-step approval chain
    state.access = recruiter;
    const createRes = await createOffer(
      new Request("http://localhost/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          application_id: 1,
          ctc_annual: 1800000,
          fixed_pay: 1600000,
          variable_pay: 200000,
          joining_date: "2027-02-01",
          expiry_date: "2027-12-31",
          approval_steps: [
            { step_label: "HR Review", approver_role: "hr", approver_user_id: 2 },
            { step_label: "Owner Approval", approver_role: "workspace_owner", approver_user_id: 3 },
          ],
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const offerId = Number(created.offer.id);
    expect(created.offer.status).toBe("draft");
    expect(created.offer.rendered_body).toContain("Annexure B");
    expect(Number(created.offer.ctc_breakup?.basic)).toBe(510000);

    // Cannot send while draft
    const earlySend = await sendOffer(
      new Request(`http://localhost/api/offers/${offerId}/send`, { method: "POST", body: JSON.stringify({}) }),
      { params: { id: String(offerId) } }
    );
    expect(earlySend.status).toBe(409);

    // 2. Submit for approval -> activates step 1
    const subRes = await submitOffer(
      new Request(`http://localhost/api/offers/${offerId}/submit`, { method: "POST" }),
      { params: { id: String(offerId) } }
    );
    expect(subRes.status).toBe(200);
    const submitted = await subRes.json();
    expect(submitted.offer.status).toBe("pending_approval");
    expect(submitted.approval_steps[0].status).toBe("pending");
    expect(submitted.approval_steps[1].status).toBe("waiting");

    // Recruiter cannot self-approve
    const selfApprove = await approveOffer(
      new Request(`http://localhost/api/offers/${offerId}/approve`, {
        method: "POST",
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: { id: String(offerId) } }
    );
    expect(selfApprove.status).toBe(403);

    // 3. Step 1 HR approves -> advances to Step 2
    state.access = hrApprover;
    const hrRes = await approveOffer(
      new Request(`http://localhost/api/offers/${offerId}/approve`, {
        method: "POST",
        body: JSON.stringify({ decision: "approve", comment: "Comp band approved" }),
      }),
      { params: { id: String(offerId) } }
    );
    expect(hrRes.status).toBe(200);
    const afterHr = await hrRes.json();
    expect(afterHr.offer.status).toBe("pending_approval");
    expect(afterHr.approval_steps[0].status).toBe("approved");
    expect(afterHr.approval_steps[1].status).toBe("pending");

    // 4. Step 2 Owner approves -> offer becomes approved
    state.access = owner;
    const ownerRes = await approveOffer(
      new Request(`http://localhost/api/offers/${offerId}/approve`, {
        method: "POST",
        body: JSON.stringify({ decision: "approve", comment: "Approved" }),
      }),
      { params: { id: String(offerId) } }
    );
    expect(ownerRes.status).toBe(200);
    expect((await ownerRes.json()).offer.status).toBe("approved");

    // 5. Send offer via built_in -> emails PDF attachment + returns signing URL
    state.access = recruiter;
    const sendRes = await sendOffer(
      new Request(`http://localhost/api/offers/${offerId}/send`, {
        method: "POST",
        body: JSON.stringify({ provider: "built_in", send_email: true, send_whatsapp: false }),
      }),
      { params: { id: String(offerId) } }
    );
    expect(sendRes.status).toBe(200);
    const sentData = await sendRes.json();
    expect(sentData.offer.status).toBe("sent");
    expect(sentData.email_sent).toBe(true);
    expect(state.sentEmails).toHaveLength(1);
    expect(state.sentEmails[0].attachments?.[0].content.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    const token = String(sentData.signing_url).split("/offer/")[1];
    expect(token.length).toBeGreaterThanOrEqual(40);

    // 6. Candidate opens public link -> sent -> viewed
    const viewRes = await publicGetOffer(
      new Request(`http://localhost/api/public/offers/${token}`),
      { params: { token } }
    );
    expect(viewRes.status).toBe(200);
    expect((await viewRes.json()).status).toBe("viewed");

    // 7. Candidate signs -> signed + SHA-256 recorded + creator alerted
    const signRes = await publicPostOffer(
      new Request(`http://localhost/api/public/offers/${token}`, {
        method: "POST",
        headers: { "x-forwarded-for": "103.22.33.44" },
        body: JSON.stringify({ action: "sign", signed_name: "Anchal Khandelwal", accept_terms: true }),
      }),
      { params: { token } }
    );
    expect(signRes.status).toBe(200);
    const signedBody = await signRes.json();
    expect(signedBody.status).toBe("signed");
    expect(signedBody.signed_pdf_sha256).toMatch(/^[a-f0-9]{64}$/);

    // Re-signing blocked with 409
    const dupSign = await publicPostOffer(
      new Request(`http://localhost/api/public/offers/${token}`, {
        method: "POST",
        body: JSON.stringify({ action: "sign", signed_name: "Someone Else", accept_terms: true }),
      }),
      { params: { token } }
    );
    expect(dupSign.status).toBe(409);

    // 8. Authenticated PDF download streams signed PDF
    const pdfRes = await downloadOfferPdf(
      new Request(`http://localhost/api/offers/${offerId}/pdf`),
      { params: { id: String(offerId) } }
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    expect(pdfRes.headers.get("content-disposition")).toContain("Anchal_Khandelwal_Offer_Letter_Signed.pdf");
    expect(Buffer.from(await pdfRes.arrayBuffer()).subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Employment offers must NOT generate an internship certificate
    const wrongCertRes = await downloadCertificatePdf(
      new Request(`http://localhost/api/offers/${offerId}/certificate`),
      { params: { id: String(offerId) } }
    );
    expect(wrongCertRes.status).toBe(400);
  });

  it("supports unpaid 6-month internship create -> approve -> send -> sign -> 2-page PDF & completion certificate", async () => {
    state.access = recruiter;
    const createRes = await createOffer(
      new Request("http://localhost/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          application_id: 1,
          offer_kind: "internship",
          designation: "Software Engineering Intern",
          duration_months: 6,
          joining_date: "2027-01-01",
          expiry_date: "2027-12-31",
          monthly_stipend: null,
          approval_steps: [{ step_label: "Owner Approval", approver_role: "workspace_owner", approver_user_id: 3 }],
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const offerId = Number(created.offer.id);
    expect(created.offer.offer_kind).toBe("internship");
    expect(Number(created.offer.duration_months)).toBe(6);
    expect(String(created.offer.end_date).slice(0, 10)).toBe("2027-06-30");
    expect(created.offer.monthly_stipend).toBeNull();
    expect(Number(created.offer.ctc_annual)).toBe(0);
    expect(created.offer.rendered_subject).toContain("Internship Offer Letter");

    // Submit & approve
    expect((await submitOffer(new Request(`http://localhost/api/offers/${offerId}/submit`, { method: "POST" }), { params: { id: String(offerId) } })).status).toBe(200);
    state.access = owner;
    expect((await approveOffer(new Request(`http://localhost/api/offers/${offerId}/approve`, { method: "POST", body: JSON.stringify({ decision: "approve" }) }), { params: { id: String(offerId) } })).status).toBe(200);

    // Send & check internship email filename
    state.access = recruiter;
    const prevCount = state.sentEmails.length;
    const sendRes = await sendOffer(
      new Request(`http://localhost/api/offers/${offerId}/send`, {
        method: "POST",
        body: JSON.stringify({ provider: "built_in", send_email: true, send_whatsapp: false }),
      }),
      { params: { id: String(offerId) } }
    );
    expect(sendRes.status).toBe(200);
    const sent = await sendRes.json();
    expect(state.sentEmails.length).toBe(prevCount + 1);
    expect(state.sentEmails[prevCount].attachments?.[0].filename).toBe("Anchal_Khandelwal_Internship_Offer_Letter.pdf");

    const token = String(sent.signing_url).split("/offer/")[1];
    const pubData = await (await publicGetOffer(new Request(`http://localhost/api/public/offers/${token}`), { params: { token } })).json();
    expect(pubData.offer_kind).toBe("internship");
    expect(pubData.duration_months).toBe(6);
    expect(pubData.monthly_stipend).toBeNull();

    // Sign
    expect((await publicPostOffer(
      new Request(`http://localhost/api/public/offers/${token}`, {
        method: "POST",
        body: JSON.stringify({ action: "sign", signed_name: "Anchal Khandelwal", accept_terms: true }),
      }),
      { params: { token } }
    )).status).toBe(200);

    // Signed internship offer PDF filename
    const pdfRes = await downloadOfferPdf(new Request(`http://localhost/api/offers/${offerId}/pdf`), { params: { id: String(offerId) } });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-disposition")).toContain("Anchal_Khandelwal_Internship_Offer_Letter_Signed.pdf");

    // 1-click Completion Certificate PDF
    const certRes = await downloadCertificatePdf(new Request(`http://localhost/api/offers/${offerId}/certificate`), { params: { id: String(offerId) } });
    expect(certRes.status).toBe(200);
    expect(certRes.headers.get("content-type")).toBe("application/pdf");
    expect(certRes.headers.get("content-disposition")).toContain("Anchal_Khandelwal_Internship_Certificate.pdf");
    expect(certRes.headers.get("x-certificate-pdf-sha256")).toMatch(/^[a-f0-9]{64}$/);
    expect(Buffer.from(await certRes.arrayBuffer()).subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });
});
