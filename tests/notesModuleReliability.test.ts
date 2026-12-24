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
      "pipeline.view": true,
      "pipeline.manage": true,
      "candidates.manage": true,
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

import { GET as listStickyNotes, POST as createStickyNote } from "@/app/api/pipeline/sticky-notes/route";
import {
  PATCH as patchStickyNote,
  DELETE as deleteStickyNote,
} from "@/app/api/pipeline/sticky-notes/[noteId]/route";
import { POST as createCandidateNote } from "@/app/api/notes/route";

describe("Notes Module Batch 1 Reliability & Security", () => {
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
      CREATE TABLE pipeline_board_sticky_notes (
        id BIGSERIAL PRIMARY KEY,
        author_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT 'yellow',
        pos_x REAL NOT NULL DEFAULT 0.85,
        pos_y REAL NOT NULL DEFAULT 0.05,
        z_index INT NOT NULL DEFAULT 1,
        is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
        visibility TEXT NOT NULL DEFAULT 'team',
        board_column TEXT NOT NULL DEFAULT 'follow_up',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE candidates (
        id BIGSERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE jobs (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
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
        created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
        assigned_recruiter_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE candidate_notes (
        id BIGSERIAL PRIMARY KEY,
        candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        note TEXT NOT NULL,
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
      permissions: {
        "pipeline.view": true,
        "pipeline.manage": true,
        "candidates.manage": true,
      },
    };
    await state.db.exec(`
      TRUNCATE app_audit_events, candidate_notes, applications, job_team, jobs, candidates,
               pipeline_board_sticky_notes, users
      RESTART IDENTITY CASCADE;

      INSERT INTO users (id, email, full_name, role, access_scope) VALUES
        (1, 'owner@example.test', 'Owner User', 'owner', 'all'),
        (2, 'r1@example.test', '', 'recruiter', 'own'),
        (3, 'r2@example.test', 'Recruiter Two', 'recruiter', 'own');

      INSERT INTO pipeline_board_sticky_notes (id, author_user_id, content, visibility, board_column) VALUES
        (10, 2, 'My follow-up', 'team', 'follow_up'),
        (20, 3, 'Teammate team note', 'team', 'team_sync'),
        (30, 3, 'Teammate secret note', 'private', 'follow_up');

      INSERT INTO candidates (id, full_name, created_by_user_id) VALUES
        (50, 'Cand One', 2),
        (60, 'Cand Shared Via Team', 3),
        (70, 'Cand Unrelated', 3);

      INSERT INTO jobs (id, title, created_by_user_id) VALUES (100, 'Dev Role', 3);
      INSERT INTO job_team (job_id, user_id) VALUES (100, 2);
      INSERT INTO applications (id, job_id, candidate_id, created_by_user_id, assigned_recruiter_user_id) VALUES
        (200, 100, 60, 3, 3);

      SELECT setval('pipeline_board_sticky_notes_id_seq', 100);
      SELECT setval('candidate_notes_id_seq', 100);
    `);
  });

  it("returns email fallback author_name, hides private notes, and computes can_edit accurately", async () => {
    const res = await listStickyNotes();
    expect(res.status).toBe(200);
    const { notes } = (await res.json()) as { notes: any[] };
    expect(notes.length).toBe(2); // note 30 hidden

    const mine = notes.find((n) => n.id === 10);
    expect(mine.author_name).toBe("r1@example.test");
    expect(mine.can_edit).toBe(true);

    const other = notes.find((n) => n.id === 20);
    expect(other.can_edit).toBe(false);

    // owner role sees team note editable, private note still hidden
    state.access = {
      user_id: 1,
      role: "owner",
      email: "owner@example.test",
      access_scope: "all",
      permissions: { "pipeline.view": true, "pipeline.manage": true, "candidates.manage": true },
    };
    const ownerRes = await listStickyNotes();
    const ownerNotes = ((await ownerRes.json()) as { notes: any[] }).notes;
    expect(ownerNotes.length).toBe(2);
    expect(ownerNotes.find((n) => n.id === 20).can_edit).toBe(true);
  });

  it("returns 201 on create, blocks teammate edits, allows owner edit on team note, and audits deletes", async () => {
    const created = await createStickyNote(
      new Request("http://test/api/pipeline/sticky-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "New note", board_column: "follow_up" }),
      })
    );
    expect(created.status).toBe(201);
    const createdId = ((await created.json()) as any).note.id;

    // Recruiter cannot edit teammate note 20
    const blocked = await patchStickyNote(
      new Request("http://test/api/pipeline/sticky-notes/20", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Tampered" }),
      }),
      { params: { noteId: "20" } }
    );
    expect(blocked.status).toBe(403);

    // Owner cannot access or delete teammate private note 30
    state.access = {
      user_id: 1,
      role: "owner",
      email: "owner@example.test",
      access_scope: "all",
      permissions: { "pipeline.view": true, "pipeline.manage": true },
    };
    const privatePatch = await patchStickyNote(
      new Request("http://test/api/pipeline/sticky-notes/30", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Peek" }),
      }),
      { params: { noteId: "30" } }
    );
    expect(privatePatch.status).toBe(404);

    // Owner can edit team note 20 and delete created note
    const ownerPatch = await patchStickyNote(
      new Request("http://test/api/pipeline/sticky-notes/20", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_pinned: true }),
      }),
      { params: { noteId: "20" } }
    );
    expect(ownerPatch.status).toBe(200);

    const del = await deleteStickyNote(
      new Request(`http://test/api/pipeline/sticky-notes/${createdId}`, { method: "DELETE" }),
      { params: { noteId: String(createdId) } }
    );
    expect(del.status).toBe(200);
    const audits = await state.db.query(
      `SELECT action FROM app_audit_events WHERE action IN ('sticky_note.created', 'sticky_note.deleted')`
    );
    expect(audits.rows.length).toBe(2);
  });

  it("hardens POST /api/notes with candidates.manage, parsePositiveInt, length cap, and team scope", async () => {
    state.access.permissions["candidates.manage"] = false;
    const forbidden = await createCandidateNote(
      new Request("http://test/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_id: 50, note: "Hello" }),
      })
    );
    expect(forbidden.status).toBe(403);

    state.access.permissions["candidates.manage"] = true;
    const badId = await createCandidateNote(
      new Request("http://test/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_id: 1.5, note: "Hello" }),
      })
    );
    expect(badId.status).toBe(400);

    const tooLong = await createCandidateNote(
      new Request("http://test/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_id: 50, note: "x".repeat(4001) }),
      })
    );
    expect(tooLong.status).toBe(400);

    // Unrelated candidate 70 -> 404
    const unrelated = await createCandidateNote(
      new Request("http://test/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_id: 70, note: "Should fail" }),
      })
    );
    expect(unrelated.status).toBe(404);

    // Candidate 60 shared via job_team -> 201 + audit
    const okTeam = await createCandidateNote(
      new Request("http://test/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_id: 60, note: "Shared note ok" }),
      })
    );
    expect(okTeam.status).toBe(201);
    const audits = await state.db.query(`SELECT action FROM app_audit_events WHERE action = 'candidate_note.created'`);
    expect(audits.rows.length).toBe(1);
  });
});
