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
      "chat.view": true,
      "candidates.view": false,
    } as Record<string, boolean>,
  },
}));

vi.mock("@/lib/db", () => {
  const query = async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  return {
    query,
    pool: {
      connect: async () => ({
        query,
        release: () => {},
      }),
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

import { verifyChatUploadMagicBytes } from "@/lib/chat/uploadStorage";
import { parseNaturalReminder, listUserReminders } from "@/lib/chat/reminders";
import { hashExternalInviteToken } from "@/lib/chat/externalInvite";
import { GET as getMentions } from "@/app/api/chat/mentions/route";
import { PUT as putPreferences } from "@/app/api/chat/preferences/route";
import {
  GET as getExternalMessages,
  POST as postExternalMessage,
} from "@/app/api/chat/external/[token]/messages/route";
import { POST as createConversation } from "@/app/api/chat/conversations/route";
import { POST as sendMessage } from "@/app/api/chat/conversations/[id]/messages/route";
import {
  PATCH as patchMessage,
  DELETE as deleteMessage,
} from "@/app/api/chat/messages/[id]/route";
import { GET as getUnread } from "@/app/api/chat/unread/route";
import { GET as getRealtime } from "@/app/api/chat/realtime/route";
import { PATCH as markRead } from "@/app/api/chat/conversations/[id]/read/route";

describe("Chat Batch 2 Messaging, Upload, Guest & Reminders Security", () => {
  const rawToken = "a".repeat(48);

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
        password_hash TEXT
      );
      CREATE TABLE candidates (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE jobs (
        id BIGSERIAL PRIMARY KEY,
        title TEXT,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE job_team (
        job_id BIGINT REFERENCES jobs(id) ON DELETE CASCADE,
        user_id BIGINT REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE TABLE applications (
        id BIGSERIAL PRIMARY KEY,
        job_id BIGINT REFERENCES jobs(id) ON DELETE CASCADE,
        candidate_id BIGINT REFERENCES candidates(id) ON DELETE CASCADE,
        created_by_user_id BIGINT,
        assigned_recruiter_user_id BIGINT
      );
      CREATE TABLE conversations (
        id BIGSERIAL PRIMARY KEY,
        name TEXT,
        type TEXT NOT NULL DEFAULT 'group',
        created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE conversation_members (
        conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        last_read_at TIMESTAMPTZ NOT NULL DEFAULT '2020-01-01T00:00:00Z',
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE TABLE messages (
        id BIGSERIAL PRIMARY KEY,
        conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        sender_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL DEFAULT '',
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        parent_message_id BIGINT REFERENCES messages(id) ON DELETE CASCADE,
        attachment_type TEXT,
        attachment_url TEXT,
        attachment_name TEXT,
        attachment_size BIGINT,
        idempotency_key TEXT,
        delivery_state TEXT DEFAULT 'sent',
        edited_at TIMESTAMPTZ,
        edited_by BIGINT,
        deleted_at TIMESTAMPTZ,
        deleted_by BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX idx_msg_idem ON messages (conversation_id, sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE TABLE message_mentions (
        id BIGSERIAL PRIMARY KEY,
        message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        entity_type TEXT NOT NULL,
        entity_id BIGINT NOT NULL,
        label TEXT NOT NULL
      );
      CREATE TABLE conversation_pins (
        conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        pinned_by BIGINT,
        PRIMARY KEY (conversation_id, message_id)
      );
      CREATE TABLE chat_user_preferences (
        user_id BIGINT PRIMARY KEY,
        mention_only BOOLEAN DEFAULT FALSE,
        desktop_sound BOOLEAN DEFAULT TRUE,
        desktop_toast BOOLEAN DEFAULT TRUE,
        email_digest BOOLEAN DEFAULT FALSE,
        email_digest_frequency TEXT DEFAULT 'daily',
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE chat_conversation_preferences (
        conversation_id BIGINT NOT NULL,
        user_id BIGINT NOT NULL,
        muted BOOLEAN DEFAULT FALSE,
        mention_only BOOLEAN DEFAULT FALSE,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE TABLE chat_external_invites (
        id BIGSERIAL PRIMARY KEY,
        conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        created_by BIGINT NOT NULL,
        external_name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        revoked_by BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE chat_policies (
        id BIGSERIAL PRIMARY KEY,
        max_file_size_mb INT DEFAULT 10,
        allow_message_edit BOOLEAN DEFAULT TRUE,
        allow_message_delete BOOLEAN DEFAULT TRUE,
        allowed_mime_categories TEXT[]
      );
      CREATE TABLE chat_reminders (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,
        conversation_id BIGINT,
        title TEXT NOT NULL,
        notes TEXT,
        due_at TIMESTAMPTZ NOT NULL,
        timezone TEXT DEFAULT 'Asia/Kolkata',
        morning_hour INT DEFAULT 9,
        notify_morning BOOLEAN DEFAULT TRUE,
        notify_60m BOOLEAN DEFAULT TRUE,
        notify_30m BOOLEAN DEFAULT TRUE,
        post_to_chat BOOLEAN DEFAULT FALSE,
        status TEXT DEFAULT 'active',
        dismissed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE chat_reminder_deliveries (
        id BIGSERIAL PRIMARY KEY,
        reminder_id BIGINT NOT NULL REFERENCES chat_reminders(id) ON DELETE CASCADE,
        recipient_user_id BIGINT NOT NULL,
        stage TEXT NOT NULL,
        scheduled_for TIMESTAMPTZ NOT NULL,
        snooze_until TIMESTAMPTZ,
        delivered_at TIMESTAMPTZ NOT NULL,
        dismissed_at TIMESTAMPTZ,
        message_id BIGINT,
        UNIQUE (reminder_id, recipient_user_id, stage)
      );
      CREATE TABLE recruitment_bot_mentions (
        id BIGSERIAL PRIMARY KEY,
        message_id BIGINT,
        conversation_id BIGINT,
        started_at TIMESTAMPTZ,
        finished_at TIMESTAMPTZ,
        outcome TEXT,
        phase_detail TEXT,
        error_detail TEXT
      );
      CREATE TABLE app_audit_events (
        id BIGSERIAL PRIMARY KEY,
        actor_user_id BIGINT,
        action TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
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
      permissions: { "chat.view": true, "candidates.view": false },
    };
    const hash = hashExternalInviteToken(rawToken);
    await state.db.exec(`
      TRUNCATE app_audit_events, recruitment_bot_mentions, chat_reminder_deliveries, chat_reminders,
               chat_policies, chat_external_invites, chat_conversation_preferences, chat_user_preferences,
               conversation_pins, message_mentions, messages, conversation_members, conversations,
               applications, job_team, jobs, candidates, users
      RESTART IDENTITY CASCADE;

      INSERT INTO users (id, email, full_name, role, access_scope, is_active) VALUES
        (1, 'owner@example.test', 'Owner User', 'workspace_owner', 'all', TRUE),
        (2, 'r1@example.test', 'Recruiter One', 'recruiter', 'own', TRUE),
        (3, 'r2@example.test', 'Recruiter Two', 'recruiter', 'own', TRUE),
        (4, 'inactive@example.test', 'Old User', 'recruiter', 'own', FALSE),
        (9, 'recruitment-bot@aasthix.invalid', 'Aasthix AI', 'recruiter', 'own', FALSE);

      INSERT INTO candidates (id, full_name, email, created_by_user_id) VALUES
        (50, 'Mine Cand', 'mine@mail.example', 2),
        (51, 'Other Cand', 'other@mail.example', 3);

      INSERT INTO conversations (id, name, type, created_by) VALUES
        (10, 'Client Sync', 'group', 2),
        (20, 'Private Group', 'group', 3);

      INSERT INTO conversation_members (conversation_id, user_id, last_read_at) VALUES
        (10, 1, '2020-01-01T00:00:00Z'),
        (10, 2, '2020-01-01T00:00:00Z'),
        (20, 3, '2020-01-01T00:00:00Z');

      INSERT INTO messages (id, conversation_id, sender_id, content, is_system, parent_message_id, deleted_at, attachment_url, created_at) VALUES
        (100, 10, 2, 'Old pre-invite secret', FALSE, NULL, NULL, NULL, '2025-01-01T00:00:00Z'),
        (101, 10, 2, 'Post-invite visible hello', FALSE, NULL, NULL, NULL, '2026-12-20T12:00:00Z'),
        (102, 10, 2, 'Internal thread reply', FALSE, 101, NULL, NULL, '2026-12-20T12:05:00Z'),
        (103, 10, 9, 'Bot secret report', TRUE, NULL, NULL, NULL, '2026-12-20T12:06:00Z'),
        (104, 10, 2, 'Deleted secret', FALSE, NULL, NOW(), NULL, '2026-12-20T12:07:00Z'),
        (105, 10, 1, 'System notice', TRUE, NULL, NULL, NULL, '2026-12-20T12:08:00Z'),
        (200, 20, 3, 'Private file msg', FALSE, NULL, NULL, '/uploads/chat/secret-other.pdf', '2026-12-20T12:00:00Z');

      INSERT INTO message_mentions (message_id, entity_type, entity_id, label) VALUES (101, 'candidate', 50, 'Mine Cand');
      INSERT INTO conversation_pins (conversation_id, message_id, pinned_by) VALUES (10, 101, 2);

      INSERT INTO chat_external_invites (id, conversation_id, created_by, external_name, token_hash, expires_at, created_at) VALUES
        (1, 10, 2, 'Guest Bob', '${hash}', '2030-01-01T00:00:00Z', '2026-12-20T10:00:00Z');

      INSERT INTO chat_user_preferences (user_id, mention_only, desktop_sound, desktop_toast, email_digest, email_digest_frequency)
      VALUES (2, TRUE, FALSE, TRUE, TRUE, 'weekly');

      INSERT INTO chat_reminders (id, user_id, conversation_id, title, due_at, post_to_chat, status) VALUES
        (1, 3, 20, 'Removed member secret', '2030-01-01T10:00:00Z', TRUE, 'active');
      INSERT INTO chat_reminder_deliveries (reminder_id, recipient_user_id, stage, scheduled_for, delivered_at) VALUES
        (1, 2, 'morning', '2030-01-01T03:30:00Z', NOW());

      SELECT setval('conversations_id_seq', 100);
      SELECT setval('messages_id_seq', 500);
    `);
  });

  it("verifies magic bytes for PDF, OOXML, OLE2, RAR, and text uploads", () => {
    expect(verifyChatUploadMagicBytes(Buffer.from("%PDF-1.7 test"), "application/pdf")).toBe(true);
    expect(verifyChatUploadMagicBytes(Buffer.from("<html><script>x</script></html>"), "application/pdf")).toBe(false);
    expect(
      verifyChatUploadMagicBytes(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    ).toBe(true);
    expect(
      verifyChatUploadMagicBytes(Buffer.from("fake zip"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    ).toBe(false);
    expect(verifyChatUploadMagicBytes(Buffer.from("hello,csv\n1,2"), "text/csv")).toBe(true);
    expect(verifyChatUploadMagicBytes(Buffer.from([0x61, 0x00, 0x62]), "text/plain")).toBe(false);
  });

  it("gates /api/chat/mentions candidates on candidates.view + scope and escapes LIKE wildcards", async () => {
    const noPerm = await getMentions(new Request("http://test/api/chat/mentions?q=Cand"));
    const noPermBody = (await noPerm.json()) as any;
    expect(noPermBody.candidates).toEqual([]);

    state.access.permissions["candidates.view"] = true;
    const withPerm = await getMentions(new Request("http://test/api/chat/mentions?q=Cand"));
    const withPermBody = (await withPerm.json()) as any;
    expect(withPermBody.candidates.length).toBe(1);
    expect(withPermBody.candidates[0].id).toBe(50);

    const wildcard = await getMentions(new Request("http://test/api/chat/mentions?q=%25"));
    const wildcardBody = (await wildcard.json()) as any;
    expect(wildcardBody.candidates.length).toBe(0);
  });

  it("blocks preferences IDOR and preserves omitted user prefs", async () => {
    const idor = await putPreferences(
      new Request("http://test/api/chat/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversations: [{ conversation_id: 20, muted: true }] }),
      })
    );
    expect(idor.status).toBe(403);

    const ok = await putPreferences(
      new Request("http://test/api/chat/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversations: [{ conversation_id: 10, muted: true }] }),
      })
    );
    expect(ok.status).toBe(200);
    const prefs = await state.db.query(`SELECT mention_only, email_digest_frequency FROM chat_user_preferences WHERE user_id = 2`);
    expect(prefs.rows[0].mention_only).toBe(true);
    expect(prefs.rows[0].email_digest_frequency).toBe("weekly");
  });

  it("scopes external guest chat to post-invite top-level non-bot messages and avoids is_system spoofing", async () => {
    const getRes = await getExternalMessages(
      new Request(`http://test/api/chat/external/${rawToken}/messages`),
      { params: { token: rawToken } }
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Cache-Control")).toContain("no-store");
    const { messages } = (await getRes.json()) as { messages: any[] };
    const contents = messages.map((m) => m.content);
    expect(contents).toContain("Post-invite visible hello");
    expect(contents).not.toContain("Old pre-invite secret");
    expect(contents).not.toContain("Internal thread reply");
    expect(contents).not.toContain("Bot secret report");
    expect(contents).not.toContain("Deleted secret");

    const postRes = await postExternalMessage(
      new Request(`http://test/api/chat/external/${rawToken}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Hello from guest" }),
      }),
      { params: { token: rawToken } }
    );
    expect(postRes.status).toBe(201);
    const inserted = await state.db.query(`SELECT is_system FROM messages WHERE content LIKE '%Hello from guest%'`);
    expect(inserted.rows[0].is_system).toBe(false);
  });

  it("blocks self-chat bypass, inactive users, cross-conv attachment reuse, and nested replies", async () => {
    const selfChat = await createConversation(
      new Request("http://test/api/chat/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "direct", member_ids: ["2"] }),
      })
    );
    expect(selfChat.status).toBe(400);

    const inactive = await createConversation(
      new Request("http://test/api/chat/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "direct", member_ids: [4] }),
      })
    );
    expect(inactive.status).toBe(400);

    const crossConvAttach = await sendMessage(
      new Request("http://test/api/chat/conversations/10/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "Stealing file",
          attachment_type: "file",
          attachment_url: "/uploads/chat/secret-other.pdf",
        }),
      }),
      { params: { id: "10" } }
    );
    expect(crossConvAttach.status).toBe(403);

    const nested = await sendMessage(
      new Request("http://test/api/chat/conversations/10/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Too deep", parent_message_id: 102 }),
      }),
      { params: { id: "10" } }
    );
    expect(nested.status).toBe(400);

    // Idempotent duplicate returns same message id
    const m1 = await sendMessage(
      new Request("http://test/api/chat/conversations/10/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Hello once", idempotency_key: "key-abc-123" }),
      }),
      { params: { id: "10" } }
    );
    const m2 = await sendMessage(
      new Request("http://test/api/chat/conversations/10/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Hello once", idempotency_key: "key-abc-123" }),
      }),
      { params: { id: "10" } }
    );
    expect(m1.status).toBe(201);
    expect(m2.status).toBe(200);
    expect(((await m1.json()) as any).message.id).toBe(((await m2.json()) as any).message.id);
  });

  it("lets workspace_owner delete messages, blocks deleted/system edits, cleans mentions & pins", async () => {
    const editDeleted = await patchMessage(
      new Request("http://test/api/chat/messages/104", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Resurrected" }),
      }),
      { params: { id: "104" } }
    );
    expect(editDeleted.status).toBe(400);

    const editSystem = await patchMessage(
      new Request("http://test/api/chat/messages/105", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Tampered system" }),
      }),
      { params: { id: "105" } }
    );
    expect(editSystem.status).toBe(403);

    state.access = {
      user_id: 1,
      role: "workspace_owner",
      email: "owner@example.test",
      access_scope: "all",
      permissions: { "chat.view": true },
    };
    const del = await deleteMessage(new Request("http://test/api/chat/messages/101", { method: "DELETE" }), {
      params: { id: "101" },
    });
    expect(del.status).toBe(200);
    const mentionsLeft = await state.db.query(`SELECT 1 FROM message_mentions WHERE message_id = 101`);
    const pinsLeft = await state.db.query(`SELECT 1 FROM conversation_pins WHERE message_id = 101`);
    expect(mentionsLeft.rows.length).toBe(0);
    expect(pinsLeft.rows.length).toBe(0);
  });

  it("validates reminders, hides removed-member alerts, fixes unread count, and guards read/realtime", async () => {
    expect(parseNaturalReminder("Meeting on 2027-02-30 at 3:00 PM").ok).toBe(false);
    expect(parseNaturalReminder("Meeting tomorrow at 15:30 PM").ok).toBe(false);
    expect(parseNaturalReminder("Client sync on 2027-05-10 at 3:30 PM").ok).toBe(true);

    const reminders = await listUserReminders(2);
    expect(reminders.activeAlerts.length).toBe(0); // removed from conversation 20

    const unreadRes = await getUnread();
    const { total_unread } = (await unreadRes.json()) as { total_unread: number };
    // Only msg 103 (bot, sender_id=9) and msg 105 (owner, sender_id=1) are top-level non-deleted messages from others
    expect(total_unread).toBe(2);

    const nonMemberRead = await markRead(
      new Request("http://test/api/chat/conversations/20/read", { method: "PATCH" }),
      { params: { id: "20" } }
    );
    expect(nonMemberRead.status).toBe(403);

    const nonMemberSse = await getRealtime(
      new Request("http://test/api/chat/realtime?conversation_id=20")
    );
    expect(nonMemberSse.status).toBe(403);
  });
});
