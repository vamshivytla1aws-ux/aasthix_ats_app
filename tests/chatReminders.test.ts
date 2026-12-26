import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthAccess } from "@/lib/rbac";

const state = vi.hoisted(() => ({ db: null as PGlite | null, user: null as AuthAccess | null, sent: vi.fn() }));
vi.mock("@/lib/db", () => {
  const query = async (sql: string, params?: unknown[]) => {
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  };
  return { query };
});
vi.mock("@/lib/rbac", () => ({
  requirePermission: async () => ({ ok: true as const, access: state.user! }),
}));
vi.mock("@/lib/chat/realtimeBus", () => ({ publishChatEvent: state.sent }));

import { computeReminderStages, listUserReminders, parseNaturalReminder, runDueChatReminders } from "@/lib/chat/reminders";
import { POST as createReminder } from "@/app/api/chat/reminders/route";
import { DELETE as deleteReminder, PATCH as patchReminder } from "@/app/api/chat/reminders/[id]/route";

const userA: AuthAccess = { user_id: 1, email: "a@test.local", role: "workspace_owner", access_scope: "all", permissions: { "chat.view": true } };
const userB: AuthAccess = { user_id: 2, email: "b@test.local", role: "recruiter", access_scope: "own", permissions: { "chat.view": true } };

describe("Chat reminders (Morning + 1 hr + 30 min with Dismiss / Snooze / Dismiss-all)", () => {
  beforeAll(async () => {
    const db = (state.db = new PGlite());
    await db.exec(readFileSync("migrations/0001_init_ats.sql", "utf8"));
    await db.exec(`
      ALTER TABLE users ADD COLUMN is_active boolean DEFAULT TRUE, ADD COLUMN access_scope text DEFAULT 'own', ADD COLUMN password_hash text;
      INSERT INTO users(email,full_name,role) VALUES ('a@test.local','User A','workspace_owner'),('b@test.local','User B','recruiter');
      INSERT INTO users(email,full_name,role,is_active) VALUES ('recruitment-bot@aasthix.invalid','Aasthix AI','user',FALSE);
    `);
    await db.exec(readFileSync("migrations/0041_chat.sql", "utf8"));
    await db.exec(readFileSync("migrations/0129_chat_reminders.sql", "utf8"));
    await db.exec(`
      INSERT INTO conversations(name,type,created_by) VALUES ('Client Sync','group',1);
      INSERT INTO conversation_members(conversation_id,user_id) VALUES (1,1),(1,2);
    `);
  }, 25_000);

  afterAll(async () => {
    await state.db?.close();
  });

  it("parses natural-language client meeting reminders in IST", () => {
    const now = new Date("2026-12-22T05:00:00Z"); // 10:30 IST
    const parsed = parseNaturalReminder("/remind Client meeting with Bellfast on 24 Dec at 3:30 PM", now);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.title).toContain("Client meeting with Bellfast");
      expect(parsed.dueAt).toBe(new Date("2026-12-24T15:30:00+05:30").toISOString());
      expect(parsed.stages.map((s) => s.stage)).toEqual(["morning", "60m", "30m"]);
    }

    const tom = parseNaturalReminder("tomorrow 11am client call", now);
    expect(tom.ok).toBe(true);
    if (tom.ok) expect(tom.dueAt).toBe(new Date("2026-12-23T11:00:00+05:30").toISOString());
  });

  it("skips past stages cleanly when created late on the same day", () => {
    const stages = computeReminderStages({
      due_at: new Date("2026-12-22T15:30:00+05:30").toISOString(),
      morning_hour: 9,
      notify_morning: true,
      notify_60m: true,
      notify_30m: true,
      created_at: new Date("2026-12-22T11:00:00+05:30").toISOString(),
    });
    expect(stages.map((s) => s.stage)).toEqual(["60m", "30m"]);
    const tight = computeReminderStages({
      due_at: new Date("2026-12-22T15:30:00+05:30").toISOString(),
      morning_hour: 9,
      notify_morning: true,
      notify_60m: true,
      notify_30m: true,
      created_at: new Date("2026-12-22T14:45:00+05:30").toISOString(),
    });
    expect(tight.map((s) => s.stage)).toEqual(["30m"]);
  });

  it("fires morning/60m/30m idempotently, keeps later alerts after Dismiss, snoozes, and stops on Dismiss-all", async () => {
    state.user = userA;
    const futureDay = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(Date.now() + 2 * 86_400_000));
    const dueAt = new Date(`${futureDay}T15:30:00+05:30`).toISOString();
    const createdBeforeMorning = new Date(Date.now() - 86_400_000).toISOString();
    const req = new Request("http://localhost/api/chat/reminders", {
      method: "POST",
      body: JSON.stringify({
        title: "Bellfast Client Call",
        dueAt,
        morningHour: 9,
        notifyMorning: true,
        notify60m: true,
        notify30m: true,
      }),
    });
    const res = await createReminder(req);
    expect(res.status).toBe(201);
    const { reminder } = await res.json();
    const id = Number(reminder.id);
    // Ensure created_at is before morning stage
    await state.db!.query("UPDATE chat_reminders SET created_at=$1 WHERE id=$2", [createdBeforeMorning, id]);

    // 1. Morning 09:00 IST (fired 3x -> only 1 delivery!)
    const tMorning = new Date(`${futureDay}T09:01:00+05:30`);
    expect((await runDueChatReminders(tMorning)).fired).toBe(1);
    expect((await runDueChatReminders(tMorning)).fired).toBe(0);
    let data = await listUserReminders(1);
    expect(data.activeAlerts).toHaveLength(1);
    expect(data.activeAlerts[0].stage).toBe("morning");

    // 2. User B cannot dismiss or delete User A's private reminder
    state.user = userB;
    expect((await patchReminder(new Request(`http://localhost/api/chat/reminders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ action: "dismiss_alert", deliveryId: Number(data.activeAlerts[0].delivery_id) }),
    }), { params: { id: String(id) } })).status).toBe(403);
    expect((await deleteReminder(new Request(`http://localhost/api/chat/reminders/${id}`, { method: "DELETE" }), { params: { id: String(id) } })).status).toBe(404);

    // 3. User A dismisses morning alert -> banner clears, 60m STILL fires!
    state.user = userA;
    expect((await patchReminder(new Request(`http://localhost/api/chat/reminders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ action: "dismiss_alert", deliveryId: Number(data.activeAlerts[0].delivery_id) }),
    }), { params: { id: String(id) } })).status).toBe(200);
    expect((await listUserReminders(1)).activeAlerts).toHaveLength(0);

    // 4. 1 hr before (14:30 IST) fires and snoozes 10 min
    expect((await runDueChatReminders(new Date(`${futureDay}T14:30:00+05:30`))).fired).toBe(1);
    data = await listUserReminders(1);
    expect(data.activeAlerts[0].stage).toBe("60m");
    expect((await patchReminder(new Request(`http://localhost/api/chat/reminders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ action: "snooze", deliveryId: Number(data.activeAlerts[0].delivery_id), minutes: 10 }),
    }), { params: { id: String(id) } })).status).toBe(200);
    expect((await listUserReminders(1)).activeAlerts).toHaveLength(0);
    expect((await runDueChatReminders(new Date(Date.now() + 11 * 60_000))).snoozed).toBe(1);

    // 5. Dismiss all stops 30m from ever firing!
    expect((await patchReminder(new Request(`http://localhost/api/chat/reminders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ action: "dismiss_all" }),
    }), { params: { id: String(id) } })).status).toBe(200);
    expect((await runDueChatReminders(new Date(`${futureDay}T15:00:00+05:30`))).fired).toBe(0);
  });

  it("posts shared group reminders once as Aasthix AI and notifies all group members", async () => {
    state.user = userA;
    await state.db!.query(
      `INSERT INTO chat_reminders(user_id, conversation_id, title, due_at, post_to_chat, created_at)
       VALUES (1, 1, 'Shared Client Demo', '2026-12-26T15:30:00+05:30', TRUE, '2026-12-22T05:00:00Z')`
    );
    expect((await runDueChatReminders(new Date("2026-12-26T15:00:00+05:30"))).fired).toBe(2); // User A + User B
    const msgs = (await state.db!.query<{ content: string }>("SELECT content FROM messages WHERE conversation_id=1")).rows;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("Shared Client Demo");
    expect((await listUserReminders(2)).activeAlerts).toHaveLength(1);
  });
});
