import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthAccess } from "@/lib/rbac";

const state = vi.hoisted(() => ({ db: null as PGlite | null, user: null as AuthAccess | null, sent: vi.fn() }));
vi.mock("@/lib/db", () => {
  const query = async (sql: string, params?: unknown[]) => {
    if (sql.startsWith("SELECT pg_try_advisory_lock")) return { rows: [{ locked: true }], rowCount: 1 };
    if (/^LOCK TABLE|^SELECT pg_advisory_(xact_lock|unlock)/.test(sql)) return { rows: [], rowCount: 0 };
    const out = await state.db!.query(sql, params);
    return { rows: out.rows, rowCount: out.rows.length || (out.affectedRows ?? 0) };
  };
  return { query, pool: { connect: async () => ({ query, release: () => {} }) } };
});
vi.mock("@/lib/rbac", () => ({
  getAuthAccess: async () => state.user,
  loadUserAccess: async (id: number) => (id === 1 ? owner : id === 2 ? recruiter : owner),
}));
vi.mock("@/lib/chat/realtimeBus", () => ({ publishChatEvent: state.sent }));

import { nextHourlyRunLabel, scheduledHourlySlot, type HourlySchedule } from "@/lib/recruitmentIntelligence/hourlySchedule";
import { runRecruitmentDelivery } from "@/lib/recruitmentIntelligence/delivery";
import { POST } from "@/app/api/recruitment-intelligence/route";

const owner: AuthAccess = {
  user_id: 1,
  email: "owner@test.local",
  role: "workspace_owner",
  access_scope: "all",
  permissions: { "candidates.view": true, "chat.view": true, "analytics.view": true, "jobs.view": true, "pipeline.view": true, "interviews.view": true },
};
const recruiter: AuthAccess = {
  user_id: 2,
  email: "recruiter@test.local",
  role: "recruiter",
  access_scope: "own",
  permissions: { "candidates.view": true, "chat.view": true },
};

const baseConfig: HourlySchedule = {
  enabled: true,
  start_hour: 9,
  end_hour: 21,
  weekdays_only: true,
  skip_if_no_change: true,
  send_to_recruiting: true,
  include_ats_delta: false,
  excluded_dates: ["2026-12-25"],
};

const postReq = (body: object) => new Request("http://localhost/api/recruitment-intelligence", { method: "POST", body: JSON.stringify(body) });

describe("Hourly Google Sheet updates (09:00-21:00 IST, Mon-Fri)", () => {
  beforeAll(async () => {
    vi.stubEnv("RECRUITMENT_BOT_ENABLED", "true");
    vi.stubEnv("RECRUITMENT_CHAT_DELIVERY_ENABLED", "true");
    const db = (state.db = new PGlite());
    await db.exec(readFileSync("migrations/0001_init_ats.sql", "utf8"));
    await db.exec(`
      ALTER TABLE users ADD COLUMN is_active boolean DEFAULT TRUE, ADD COLUMN access_scope text DEFAULT 'own', ADD COLUMN password_hash text;
      CREATE TABLE user_permissions(user_id bigint REFERENCES users(id), permission_key text, allowed boolean);
      CREATE TABLE job_team(job_id bigint, user_id bigint);
      ALTER TABLE applications ADD COLUMN assigned_recruiter_user_id bigint, ADD COLUMN stage text;
      INSERT INTO users(email,full_name,role,access_scope) VALUES ('owner@test.local','Owner','workspace_owner','all'),('recruiter@test.local','Priya','recruiter','own');
    `);
    for (const file of [
      "0013_applications_interview_schedule.sql",
      "0041_chat.sql",
      "0123_recruitment_intelligence.sql",
      "0124_recruitment_chat_context.sql",
      "0125_ats_chat_questions.sql",
      "0126_ai_bot_and_recruiter_activity.sql",
      "0127_hourly_sheet_updates.sql",
      "0127_hourly_sheet_updates.sql", // verify idempotent re-run
      "0128_hourly_update_group.sql",
    ]) {
      await db.exec(readFileSync(`migrations/${file}`, "utf8"));
      if (file === "0041_chat.sql") {
        await db.exec(`
          ALTER TABLE messages ADD COLUMN deleted_at timestamptz, ADD COLUMN edited_at timestamptz, ADD COLUMN parent_message_id bigint REFERENCES messages(id);
          CREATE TABLE chat_external_invites(conversation_id bigint, revoked_at timestamptz, expires_at timestamptz);
        `);
      }
    }
    await db.exec(`
      INSERT INTO conversations(name,type,created_by) VALUES ('Mgmt','group',1),('Recruiting','group',1);
      INSERT INTO conversation_members(conversation_id,user_id) VALUES (1,1),(2,1),(2,2);
      INSERT INTO recruitment_report_targets(audience,conversation_id,approved_by,enabled) VALUES ('management',1,1,TRUE),('recruiting',2,1,TRUE);
      INSERT INTO recruitment_sheet_source(spreadsheet_id,worksheet,header_row,sync_enabled,interval_minutes,last_success_at)
        VALUES ('sheet_1','Tab1',1,TRUE,5,'2026-12-22T06:28:00Z');
      INSERT INTO recruitment_sheet_submissions(source_id,worksheet,source_no,submitted_on,recruiter,recruiter_user_id,client,role,candidate,status,status_origin,fingerprint,first_seen_at)
        VALUES (1,'Tab1','S001','2026-12-22','Priya',2,'Bellfast','React Engineer','Arjun','SUBMITTED','rules','fp1','2026-12-22T05:50:00Z');
      INSERT INTO recruitment_sheet_changes(submission_id,changed_fields,previous_status,current_status,previous_feedback,current_feedback,detected_at)
        VALUES (1,ARRAY['status'],'SUBMITTED','L1_CLEARED','Submitted','L1 cleared','2026-12-22T06:10:00Z');
    `);
  }, 25_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await state.db?.close();
  });

  it("enforces exact IST Mon-Fri 09:00-21:00 boundaries, grace cutoff, weekends, and holidays", () => {
    // 2026-12-21 = Monday, 2026-12-22 = Tuesday, 2026-12-25 = Friday (holiday), 2026-12-26 = Saturday, 2026-12-27 = Sunday
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-21T03:29:00Z"))).toBeNull(); // Mon 08:59 IST
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-21T03:30:00Z"))).toMatchObject({ key: "2026-12-21:morning", kind: "morning" }); // Mon 09:00 IST
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-22T06:30:00Z"))).toMatchObject({ key: "2026-12-22:hourly:12", kind: "hourly", windowFrom: "2026-12-22T11:00:00+05:30", windowTo: "2026-12-22T12:00:00+05:30" }); // Tue 12:00 IST
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-22T07:19:00Z"))).toMatchObject({ key: "2026-12-22:hourly:12" }); // Tue 12:49 IST (grace OK)
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-22T07:25:00Z"))).toBeNull(); // Tue 12:55 IST (grace cutoff)
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-24T15:30:00Z"))).toMatchObject({ key: "2026-12-24:eod", kind: "eod" }); // Thu 21:00 IST
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-24T16:30:00Z"))).toBeNull(); // Thu 22:00 IST
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-25T06:30:00Z"))).toBeNull(); // Fri holiday 12:00 IST
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-26T04:30:00Z"))).toBeNull(); // Sat 10:00 IST
    expect(scheduledHourlySlot(baseConfig, new Date("2026-12-27T09:30:00Z"))).toBeNull(); // Sun 15:00 IST
    expect(nextHourlyRunLabel(baseConfig, new Date("2026-12-24T15:35:00Z"))).toBe("2026-12-28 9:00 AM IST"); // Skips Fri holiday + Sat + Sun!
  });

  it("disables legacy pulse slots and aligns EOD to 21:00", async () => {
    const db = state.db!;
    const rows = (await db.query<{ slot_key: string; local_time: string; enabled: boolean }>(
      "SELECT slot_key, local_time, enabled FROM recruitment_report_schedule ORDER BY slot_key"
    )).rows;
    const byKey = new Map(rows.map((r) => [r.slot_key, r]));
    for (const p of ["pulse-1", "pulse-2", "pulse-3", "pulse-4"]) {
      expect(byKey.get(p)?.enabled).toBe(false);
    }
    expect(byKey.get("eod")?.local_time).toBe("21:00");
  });

  it("posts 1-hour deltas idempotently, respects RBAC in Recruiting, skips quiet hours, and keeps morning/EOD", async () => {
    const db = state.db!;
    // 1. Tue 12:00 IST (06:30Z): 1 new submission (11:20 IST) + 1 status change (11:40 IST)
    const noon = new Date("2026-12-22T06:30:00Z");
    expect(await runRecruitmentDelivery(noon, false)).toMatchObject({ delivered: 2 });
    // Repeating at 12:01 & 12:05 must NOT duplicate
    expect(await runRecruitmentDelivery(new Date("2026-12-22T06:31:00Z"), false)).toMatchObject({ delivered: 0 });
    expect(await runRecruitmentDelivery(new Date("2026-12-22T06:35:00Z"), false)).toMatchObject({ delivered: 0 });

    const msgs = (await db.query<{ conversation_id: number; content: string }>("SELECT conversation_id, content FROM messages ORDER BY id")).rows;
    const mgmt = msgs.find((m) => Number(m.conversation_id) === 1)!;
    const rec = msgs.find((m) => Number(m.conversation_id) === 2)!;
    expect(mgmt.content).toContain("Hourly Sheet update (11:00–12:00 IST)");
    expect(mgmt.content).toContain("Last hour: 1 new submission · 1 status change (L1 cleared 1)");
    expect(mgmt.content).toContain("Bellfast 1");
    // Scoped recruiting group (contains Priya with access_scope='own') gets neutral ping only!
    expect(rec.content).toContain("2 new Sheet updates in the last hour");
    expect(rec.content).not.toContain("Bellfast");

    // 2. Tue 13:00 IST (07:30Z): zero changes in 12:00-13:00 -> skipped!
    await db.query("UPDATE recruitment_sheet_source SET last_success_at='2026-12-22T07:28:00Z' WHERE id=1");
    expect(await runRecruitmentDelivery(new Date("2026-12-22T07:30:00Z"), false)).toMatchObject({ delivered: 0 });

    // 3. Tue 21:00 IST (15:30Z): EOD STILL posts even with zero changes in 20:00-21:00!
    await db.query("UPDATE recruitment_sheet_source SET last_success_at='2026-12-22T15:28:00Z' WHERE id=1");
    expect(await runRecruitmentDelivery(new Date("2026-12-22T15:30:00Z"), false)).toMatchObject({ delivered: 2 });

    // 4. Saturday 12:00 IST: skipped!
    await db.query("UPDATE recruitment_sheet_source SET last_success_at='2026-12-26T06:28:00Z' WHERE id=1");
    expect(await runRecruitmentDelivery(new Date("2026-12-26T06:30:00Z"), false)).toMatchObject({ delivered: 0 });
  });

  it("validates hourly_schedule API permissions and date/hour inputs", async () => {
    state.user = recruiter;
    expect((await POST(postReq({
      action: "hourly_schedule",
      schedule: { enabled: true, startHour: 9, endHour: 21, weekdaysOnly: true, skipIfNoChange: true, sendToRecruiting: true, includeAtsDelta: false, excludedDates: [] },
    }))).status).toBe(403);

    state.user = owner;
    expect((await POST(postReq({
      action: "hourly_schedule",
      schedule: { enabled: true, startHour: 21, endHour: 9, weekdaysOnly: true, skipIfNoChange: true, sendToRecruiting: true, includeAtsDelta: false, excludedDates: [] },
    }))).status).toBe(400);
    expect((await POST(postReq({
      action: "hourly_schedule",
      schedule: { enabled: true, startHour: 9, endHour: 21, weekdaysOnly: true, skipIfNoChange: true, sendToRecruiting: true, includeAtsDelta: false, excludedDates: ["bad-date"] },
    }))).status).toBe(400);
    expect((await POST(postReq({
      action: "hourly_schedule",
      schedule: { enabled: true, startHour: 9, endHour: 21, weekdaysOnly: true, skipIfNoChange: true, sendToRecruiting: true, includeAtsDelta: true, excludedDates: ["2026-12-25"] },
    }))).status).toBe(200);
  });

  it("creates a dedicated hourly updates group and routes hourly ticks ONLY there", async () => {
    const db = state.db!;
    state.user = owner;
    const res = await POST(postReq({ action: "create_hourly_group", name: "Aasthix AI Hourly Updates", memberIds: [2] }));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload).toMatchObject({ saved: true, name: "Aasthix AI Hourly Updates", allWorkspaceWide: false });
    const convId = Number(payload.conversationId);

    // Trigger Wed 12:00 IST with 1 new change in 11:00-12:00 IST
    await db.query("UPDATE recruitment_sheet_source SET last_success_at='2026-12-23T06:28:00Z' WHERE id=1");
    await db.query(
      `INSERT INTO recruitment_sheet_changes(submission_id,changed_fields,previous_status,current_status,previous_feedback,current_feedback,detected_at)
       VALUES (1,ARRAY['status'],'L1_CLEARED','OFFER_RELEASED','L1 cleared','Offer released','2026-12-23T06:15:00Z')`
    );
    const beforeMgmt = (await db.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM messages WHERE conversation_id IN (1,2)")).rows[0].c;
    expect(await runRecruitmentDelivery(new Date("2026-12-23T06:30:00Z"), false)).toMatchObject({ delivered: 1 });
    const afterMgmt = (await db.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM messages WHERE conversation_id IN (1,2)")).rows[0].c;
    const hourlyMsgs = (await db.query<{ content: string }>("SELECT content FROM messages WHERE conversation_id=$1", [convId])).rows;
    expect(afterMgmt).toBe(beforeMgmt);
    expect(hourlyMsgs).toHaveLength(1);
    expect(hourlyMsgs[0].content).toContain("Hourly Sheet update (11:00–12:00 IST)");
    // Scoped member (Priya) is in the group, so no restricted client names leak!
    expect(hourlyMsgs[0].content).not.toContain("Bellfast");
  });
});
