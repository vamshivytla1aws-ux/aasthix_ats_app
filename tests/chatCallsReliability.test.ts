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
      "access_control.manage": false,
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
  requireAdmin: async () =>
    ["admin", "workspace_owner", "owner"].includes(state.access.role)
      ? { ok: true as const, access: state.access }
      : { ok: false as const, status: 403 as const, error: "Admin required" },
}));

import { canModerateCall, canStartCallByPolicy, roleRank } from "@/lib/chatCallGovernance";
import { resolveCallCorrelationId } from "@/lib/chat/callCorrelation";
import { normalizeCallSessionId } from "@/lib/chat/callSessions";
import { GET as getSignal, POST as postSignal } from "@/app/api/chat/calls/[roomId]/signal/route";
import { POST as joinCall } from "@/app/api/chat/calls/[roomId]/join/route";
import { POST as leaveCall } from "@/app/api/chat/calls/[roomId]/leave/route";
import { POST as endCall } from "@/app/api/chat/conversations/[id]/calls/end/route";
import { GET as getCallHealth } from "@/app/api/chat/calls/health/route";
import { PUT as putCallPolicy } from "@/app/api/chat/calls/policy/route";

describe("Chat Calls Batch 3 Security & Reliability", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id BIGSERIAL PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        full_name TEXT,
        role TEXT NOT NULL DEFAULT 'recruiter'
      );
      CREATE TABLE conversations (
        id BIGSERIAL PRIMARY KEY,
        name TEXT,
        type TEXT NOT NULL DEFAULT 'group',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE conversation_members (
        conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE TABLE messages (
        id BIGSERIAL PRIMARY KEY,
        conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        sender_id BIGINT,
        content TEXT NOT NULL DEFAULT '',
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE chat_policies (
        id BIGSERIAL PRIMARY KEY,
        call_start_scope TEXT NOT NULL DEFAULT 'all',
        call_share_scope TEXT NOT NULL DEFAULT 'all',
        max_call_participants INT NOT NULL DEFAULT 2,
        allow_external_live_calls BOOLEAN NOT NULL DEFAULT FALSE,
        updated_by BIGINT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE chat_call_rooms (
        id BIGSERIAL PRIMARY KEY,
        conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'call',
        status TEXT NOT NULL DEFAULT 'active',
        provider TEXT NOT NULL DEFAULT 'ats_native',
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        ended_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        ended_at TIMESTAMPTZ,
        ended_reason TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE chat_call_participants (
        id BIGSERIAL PRIMARY KEY,
        room_id BIGINT NOT NULL REFERENCES chat_call_rooms(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        client_kind TEXT DEFAULT 'web',
        livekit_identity TEXT,
        muted BOOLEAN NOT NULL DEFAULT FALSE,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        left_at TIMESTAMPTZ
      );
      CREATE TABLE chat_call_removed_participants (
        room_id BIGINT NOT NULL REFERENCES chat_call_rooms(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        removed_by_user_id BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (room_id, user_id)
      );
      CREATE TABLE chat_call_signals (
        id BIGSERIAL PRIMARY KEY,
        room_id BIGINT NOT NULL REFERENCES chat_call_rooms(id) ON DELETE CASCADE,
        from_user_id BIGINT NOT NULL,
        to_user_id BIGINT,
        signal_type TEXT NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE chat_call_events (
        id BIGSERIAL PRIMARY KEY,
        room_id BIGINT NOT NULL REFERENCES chat_call_rooms(id) ON DELETE CASCADE,
        conversation_id BIGINT NOT NULL,
        user_id BIGINT,
        event_type TEXT NOT NULL,
        event_key TEXT UNIQUE,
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
      permissions: { "chat.view": true, "access_control.manage": false },
    };
    await state.db.exec(`
      TRUNCATE app_audit_events, chat_call_events, chat_call_signals, chat_call_removed_participants,
               chat_call_participants, chat_call_rooms, chat_policies, messages, conversation_members,
               conversations, users
      RESTART IDENTITY CASCADE;

      INSERT INTO users (id, email, full_name, role) VALUES
        (1, 'owner@example.test', 'Owner User', 'workspace_owner'),
        (2, 'r1@example.test', 'Recruiter One', 'recruiter'),
        (3, 'r2@example.test', 'Recruiter Two', 'recruiter'),
        (4, 'outsider@example.test', 'Outsider', 'recruiter');

      INSERT INTO conversations (id, name, type) VALUES (10, 'Standup', 'group');
      INSERT INTO conversation_members (conversation_id, user_id) VALUES (10, 1), (10, 2), (10, 3);
      INSERT INTO chat_policies (id, call_start_scope, call_share_scope, max_call_participants) VALUES (1, 'all', 'all', 2);
      INSERT INTO chat_call_rooms (id, conversation_id, title, status, provider, created_by_user_id) VALUES (50, 10, 'Standup Call', 'active', 'ats_native', 1);
      INSERT INTO chat_call_participants (room_id, user_id, session_id, muted, last_seen_at) VALUES (50, 2, 'sess-orig', TRUE, NOW());
      SELECT setval('chat_call_participants_id_seq', 100);
    `);
  });

  it("ranks workspace_owner/owner equal to admin and sanitizes correlation/session IDs", () => {
    expect(roleRank("workspace_owner")).toBe(4);
    expect(roleRank("owner")).toBe(4);
    expect(
      canStartCallByPolicy(
        { user_id: 1, role: "workspace_owner" },
        { call_start_scope: "admin_plus", call_share_scope: "all", max_call_participants: 10, allow_external_live_calls: false }
      )
    ).toBe(true);
    expect(canModerateCall({ user_id: 1, role: "workspace_owner" }, 2)).toBe(true);

    expect(normalizeCallSessionId("a!1")).not.toBe(normalizeCallSessionId("a?1"));
    expect(resolveCallCorrelationId({ correlationHeader: "abc\n\rINJECTED" })).toBe("abcINJECTED");
    expect(resolveCallCorrelationId({})).not.toBe(resolveCallCorrelationId({}));
  });

  it("blocks non-moderator moderation signals, invalid targets, unknown signal types, and removed users", async () => {
    const modDenied = await postSignal(
      new Request("http://test/api/chat/calls/50/signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signal_type: "moderation_mute", to_user_id: 3 }),
      }),
      { params: { roomId: "50" } }
    );
    expect(modDenied.status).toBe(403);

    const badType = await postSignal(
      new Request("http://test/api/chat/calls/50/signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signal_type: "not_a_real_signal" }),
      }),
      { params: { roomId: "50" } }
    );
    expect(badType.status).toBe(400);

    const outsiderTarget = await postSignal(
      new Request("http://test/api/chat/calls/50/signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signal_type: "ice", to_user_id: 4 }),
      }),
      { params: { roomId: "50" } }
    );
    expect(outsiderTarget.status).toBe(403);

    // Removed user blocked from GET/POST /signal
    await state.db.query(`INSERT INTO chat_call_removed_participants (room_id, user_id) VALUES (50, 2)`);
    const removedGet = await getSignal(new Request("http://test/api/chat/calls/50/signal"), {
      params: { roomId: "50" },
    });
    expect(removedGet.status).toBe(403);
  });

  it("preserves moderator mute on rejoin and returns 400 on missing session_id", async () => {
    const noSess = await joinCall(
      new Request("http://test/api/chat/calls/50/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: { roomId: "50" } }
    );
    expect(noSess.status).toBe(400);

    const rejoin = await joinCall(
      new Request("http://test/api/chat/calls/50/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: "sess-new-tab" }),
      }),
      { params: { roomId: "50" } }
    );
    expect(rejoin.status).toBe(200);
    const body = (await rejoin.json()) as any;
    expect(body.muted).toBe(true);

    const row = await state.db.query(
      `SELECT muted FROM chat_call_participants WHERE room_id = 50 AND session_id = 'sess-new-tab'`
    );
    expect(row.rows[0].muted).toBe(true);
  });

  it("enforces moderator check on /end, membership on /leave, access_control.manage on /health, and strict /policy validation", async () => {
    // Non-host recruiter cannot end call for all
    const endDenied = await endCall(
      new Request("http://test/api/chat/conversations/10/calls/end", { method: "POST" }),
      { params: { id: "10" } }
    );
    expect(endDenied.status).toBe(403);

    // Outsider cannot call /leave
    state.access.user_id = 4;
    const leaveDenied = await leaveCall(
      new Request("http://test/api/chat/calls/50/leave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: "s1" }),
      }),
      { params: { roomId: "50" } }
    );
    expect(leaveDenied.status).toBe(403);

    // Basic user cannot read /api/chat/calls/health
    state.access = {
      user_id: 2,
      role: "recruiter",
      email: "r1@example.test",
      access_scope: "own",
      permissions: { "chat.view": true, "access_control.manage": false },
    };
    const healthDenied = await getCallHealth();
    expect(healthDenied.status).toBe(403);

    // workspace_owner rejected on invalid policy input
    state.access = {
      user_id: 1,
      role: "workspace_owner",
      email: "owner@example.test",
      access_scope: "all",
      permissions: { "chat.view": true, "access_control.manage": true },
    };
    const badPolicy = await putCallPolicy(
      new Request("http://test/api/chat/calls/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ call_start_scope: "bogus", call_share_scope: "all", max_call_participants: 10 }),
      })
    );
    expect(badPolicy.status).toBe(400);

    // Host/workspace_owner can end call for all
    const endOk = await endCall(
      new Request("http://test/api/chat/conversations/10/calls/end", { method: "POST" }),
      { params: { id: "10" } }
    );
    expect(endOk.status).toBe(200);
  });
});
