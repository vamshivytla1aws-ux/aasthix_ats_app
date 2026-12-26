import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  extractLast10Digits,
  normalizePhoneToE164,
  toMetaRecipientDigits,
} from "@/lib/whatsapp/config";
import {
  verifyWhatsAppChallengeToken,
  verifyWhatsAppWebhookSignature,
} from "@/lib/whatsapp/client";
import {
  handleIncomingWhatsAppWebhook,
  parseStopKeyword,
  renderTemplatePreview,
  sendCandidateWhatsAppReply,
  sendCandidateWhatsAppTemplate,
  type WhatsAppQueryable,
} from "@/lib/whatsapp/service";

const MIGRATION_0140 = fs.readFileSync(
  path.join(process.cwd(), "migrations/0140_whatsapp_cloud_api.sql"),
  "utf8"
);

describe("Meta WhatsApp Cloud API — Batch 1", () => {
  let db: PGlite;
  let queryable: WhatsAppQueryable;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE
      );
      CREATE TABLE candidates (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        phone TEXT,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        assigned_recruiter_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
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
        CONSTRAINT alerts_user_application_type_unique UNIQUE (user_id, application_id, type)
      );
      INSERT INTO users (id, full_name, email) VALUES (1, 'Priya Recruiter', 'priya@test.local');
      INSERT INTO candidates (id, full_name, phone, created_by_user_id) VALUES
        (10, 'Arjun Dev', '9876543210', 1),
        (11, 'OptOut Candidate', '+919998887776', 1);
      INSERT INTO applications (id, candidate_id, assigned_recruiter_user_id, created_by_user_id)
        VALUES (100, 10, 1, 1);
    `);
    // Double-run migration 0140 to verify strict idempotency
    await db.exec(MIGRATION_0140);
    await db.exec(MIGRATION_0140);
    queryable = {
      query: (text: string, values?: unknown[]) => db.query(text, values),
    } as unknown as WhatsAppQueryable;
  }, 25_000);

  afterAll(async () => {
    await db?.close();
  });

  it("seeds all 5 default Utility templates idempotently", async () => {
    const res = await db.query(`SELECT key, meta_template_name, category FROM whatsapp_templates ORDER BY key`);
    expect(res.rows).toEqual([
      { key: "ai_interview_invite", meta_template_name: "ai_interview_invite_v1", category: "UTILITY" },
      { key: "interview_reminder", meta_template_name: "interview_reminder_v1", category: "UTILITY" },
      { key: "interview_scheduled", meta_template_name: "interview_scheduled_v1", category: "UTILITY" },
      { key: "screening_invite", meta_template_name: "screening_invite_v1", category: "UTILITY" },
      { key: "self_schedule_invite", meta_template_name: "self_schedule_invite_v1", category: "UTILITY" },
    ]);
  });

  it("normalizes Indian 10-digit numbers to +91 and preserves explicit country codes", () => {
    expect(normalizePhoneToE164("9876543210")).toBe("+919876543210");
    expect(normalizePhoneToE164("09876543210")).toBe("+919876543210");
    expect(normalizePhoneToE164("91 98765-43210")).toBe("+919876543210");
    expect(normalizePhoneToE164("+1 (415) 555-0100")).toBe("+14155550100");
    expect(normalizePhoneToE164("00447911123456")).toBe("+447911123456");
    expect(normalizePhoneToE164("12345")).toBeNull();
    expect(toMetaRecipientDigits("+919876543210")).toBe("919876543210");
    expect(extractLast10Digits("+91 98765-43210")).toBe("9876543210");
  });

  it("verifies HMAC-SHA256 webhook signatures and challenge tokens in constant time", () => {
    const secret = "test-app-secret-123456";
    const rawBody = JSON.stringify({ object: "whatsapp_business_account" });
    const goodSig = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

    expect(verifyWhatsAppWebhookSignature(rawBody, goodSig, secret)).toBe(true);
    expect(verifyWhatsAppWebhookSignature(rawBody + " ", goodSig, secret)).toBe(false);
    expect(verifyWhatsAppWebhookSignature(rawBody, "sha256=deadbeef", secret)).toBe(false);
    expect(verifyWhatsAppWebhookSignature(rawBody, null, secret)).toBe(false);

    expect(verifyWhatsAppChallengeToken("my-token", "my-token")).toBe(true);
    expect(verifyWhatsAppChallengeToken("wrong", "my-token")).toBe(false);
    expect(verifyWhatsAppChallengeToken("", "my-token")).toBe(false);
  });

  it("detects STOP keywords and renders template previews", () => {
    expect(parseStopKeyword("STOP")).toBe(true);
    expect(parseStopKeyword("  stop! ")).toBe(true);
    expect(parseStopKeyword("Unsubscribe")).toBe(true);
    expect(parseStopKeyword("opt out")).toBe(true);
    expect(parseStopKeyword("Yes please stop by at 4pm")).toBe(false);

    expect(
      renderTemplatePreview("Hi {{1}}, interview for {{2}} at {{3}}.", ["Arjun", "SDE2", "4 PM"])
    ).toBe("Hi Arjun, interview for SDE2 at 4 PM.");
  });

  it("enforces opt-in on template sends, 24h window on replies, monotonic statuses, alerts, and STOP auto opt-out", async () => {
    const sendTemplateMock = vi.fn().mockResolvedValue({ ok: true, messageId: "wamid.out.1", status: "sent" });
    const sendTextMock = vi.fn().mockResolvedValue({ ok: true, messageId: "wamid.out.2", status: "sent" });

    // Blocked when candidate has not opted in
    const blocked = await sendCandidateWhatsAppTemplate({
      candidateId: 10,
      applicationId: 100,
      templateKey: "interview_scheduled",
      bodyParams: ["Arjun", "SDE2", "Aasthix", "27 Dec 4 PM", "https://meet.test"],
      actorUserId: 1,
      db: queryable,
      sendFn: sendTemplateMock,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe("OPT_IN_REQUIRED");
    expect(sendTemplateMock).not.toHaveBeenCalled();

    // Enable opt-in & send Utility template
    await db.query(`UPDATE candidates SET whatsapp_opt_in = TRUE WHERE id IN (10, 11)`);
    const sent = await sendCandidateWhatsAppTemplate({
      candidateId: 10,
      applicationId: 100,
      templateKey: "interview_scheduled",
      bodyParams: ["Arjun", "SDE2", "Aasthix", "27 Dec 4 PM", "https://meet.test"],
      actorUserId: 1,
      db: queryable,
      sendFn: sendTemplateMock,
    });
    expect(sent.ok).toBe(true);
    expect(sendTemplateMock).toHaveBeenCalledTimes(1);

    // Free-form reply blocked while 24h window is closed
    const closedWin = await sendCandidateWhatsAppReply({
      candidateId: 10,
      body: "Following up!",
      actorUserId: 1,
      db: queryable,
      sendFn: sendTextMock,
    });
    expect(closedWin.ok).toBe(false);
    if (!closedWin.ok) expect(closedWin.code).toBe("WINDOW_CLOSED");

    // Monotonic status update: sent -> read, then stale 'delivered' must NOT regress
    await handleIncomingWhatsAppWebhook(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  statuses: [{ id: "wamid.out.1", status: "read" }],
                },
              },
            ],
          },
        ],
      },
      queryable
    );
    await handleIncomingWhatsAppWebhook(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  statuses: [{ id: "wamid.out.1", status: "delivered" }],
                },
              },
            ],
          },
        ],
      },
      queryable
    );
    const statusRow = await db.query(
      `SELECT status FROM whatsapp_messages WHERE provider_message_id = 'wamid.out.1'`
    );
    expect((statusRow.rows[0] as { status: string }).status).toBe("read");

    // Inbound reply creates message + recruiter alert + opens 24h window; duplicate wamid ignored
    const nowSec = String(Math.floor(Date.now() / 1000));
    const inboundPayload = {
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  { id: "wamid.in.1", from: "919876543210", type: "text", timestamp: nowSec, text: { body: "Confirmed, thank you!" } },
                ],
              },
            },
          ],
        },
      ],
    };
    const r1 = await handleIncomingWhatsAppWebhook(inboundPayload, queryable);
    const r2 = await handleIncomingWhatsAppWebhook(inboundPayload, queryable);
    expect(r1.messagesProcessed).toBe(1);
    expect(r2.messagesProcessed).toBe(0);

    const alertRes = await db.query(
      `SELECT user_id, application_id, type, message FROM alerts WHERE type = 'whatsapp_reply'`
    );
    expect(alertRes.rows).toHaveLength(1);
    expect((alertRes.rows[0] as { message: string }).message).toContain("Confirmed, thank you!");

    // Free-form reply now succeeds inside open 24h window
    const openReply = await sendCandidateWhatsAppReply({
      candidateId: 10,
      applicationId: 100,
      body: "Great, see you then!",
      actorUserId: 1,
      db: queryable,
      sendFn: sendTextMock,
    });
    expect(openReply.ok).toBe(true);

    // STOP keyword automatically opts candidate out
    const stopRes = await handleIncomingWhatsAppWebhook(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    { id: "wamid.in.stop", from: "919998887776", type: "text", timestamp: nowSec, text: { body: "STOP" } },
                  ],
                },
              },
            ],
          },
        ],
      },
      queryable
    );
    expect(stopRes.optOuts).toBe(1);
    const optRow = await db.query(
      `SELECT whatsapp_opt_in, whatsapp_opt_in_source FROM candidates WHERE id = 11`
    );
    expect(optRow.rows[0]).toEqual({ whatsapp_opt_in: false, whatsapp_opt_in_source: "stop_keyword" });
  });
});
