import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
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
  loadUserAccess: async (id: number) => id === 1 ? owner : id === 2 ? recruiter : id === 4 ? admin : outsider,
}));
vi.mock("@/lib/chat/realtimeBus", () => ({ publishChatEvent: state.sent }));

import { applySheet, readSource, reviewFeedback, synchronize } from "@/lib/recruitmentIntelligence/sync";
import { classifyRules, noticeDays, validDay, ctcPaise } from "@/lib/recruitmentIntelligence/domain";
import { dateRange, report, searchCandidate } from "@/lib/recruitmentIntelligence/report";
import { candidateText, enqueueMention, groupText, runRecruitmentDelivery, runRecruitmentTick, scheduledSlots } from "@/lib/recruitmentIntelligence/delivery";
import { candidateStatusTerm, describeInterview } from "@/lib/recruitmentIntelligence/question";
import { boardAnswer, boardQuestion } from "@/lib/recruitmentIntelligence/board";
import { normalizeSheet, readSheet, type Source } from "@/lib/recruitmentIntelligence/sheet";
import { GET, POST } from "@/app/api/recruitment-intelligence/route";

const owner: AuthAccess = { user_id: 1, email: "owner@example.test", role: "workspace_owner",
  access_scope: "all", permissions: { "candidates.view": true, "chat.view": true, "analytics.view": true, "pipeline.view": true, "interviews.view": true, "jobs.view": true } };
const recruiter: AuthAccess = { user_id: 2, email: "r@example.test", role: "recruiter",
  access_scope: "own", permissions: { "candidates.view": true, "chat.view": true } };
const outsider: AuthAccess = { user_id: 3, email: "staff@example.test", role: "employee",
  access_scope: "own", permissions: { "chat.view": true } };
const admin: AuthAccess = { ...owner, user_id: 4, email: "admin@example.test", role: "admin" };
const source: Source = { spreadsheet_id: "fictional_sheet_for_testing", worksheet: "Recruiting pilot", header_row: 1,
  column_mapping: {}, recruiter_mapping: { RecruiterA: 2, RecruiterB: 1 }, sync_enabled: false,
  interval_minutes: 5, last_attempt_at: null, last_success_at: null };
const headers = ["Candidate Name", "Client", "DATE", "S.No", "Recruiter name", "Role", "Email", "Contact", "Client Feedback", "Notice Period"];
const first = ["Tara Fiction", "Test Client", "21-12-2026", "007", "Recruiter A", "Engineer", "tara@example.test", "", "", "Immediate"];
const second = ["Tara Fiction", "Another Client", "21-12-2026", "008", "Recruiter B", "Engineer", "tara@example.test", "", "L1 cleared, L2 pending", "15 days"];
const date = new Date("2026-12-21T13:00:00Z");
const request = (data: object) => new Request("http://localhost/api/recruitment-intelligence", { method: "POST", body: JSON.stringify(data) });

describe("Aasthix AI recruitment pilot", () => {
  beforeAll(async () => {
    vi.stubEnv("RECRUITMENT_BOT_ENABLED", "true");
    vi.stubEnv("RECRUITMENT_IDENTITY_SECRET", "test-key-for-anonymized-recruitment-fixture-only");
    vi.stubEnv("RECRUITMENT_FEEDBACK_AI_ENABLED", "false");
    vi.stubEnv("RECRUITMENT_CHAT_AI_ENABLED", "false");
    const db = state.db = new PGlite();
    await db.exec(readFileSync("migrations/0001_init_ats.sql", "utf8"));
    await db.exec(`
      ALTER TABLE users ADD COLUMN is_active boolean DEFAULT TRUE, ADD COLUMN access_scope text DEFAULT 'own', ADD COLUMN password_hash text;
      CREATE TABLE user_permissions(user_id bigint REFERENCES users(id), permission_key text, allowed boolean);
      CREATE TABLE job_team(job_id bigint, user_id bigint);
      ALTER TABLE applications ADD COLUMN assigned_recruiter_user_id bigint, ADD COLUMN stage text;
      ALTER TABLE candidates ADD COLUMN IF NOT EXISTS skills text;
      INSERT INTO users(email,full_name) VALUES ('owner@example.test','Owner'),('r@example.test','Recruiter A'),('staff@example.test','Staff'),('admin@example.test','Admin');
    `);
    for (const file of ["0013_applications_interview_schedule.sql", "0034_applications_interview_ops.sql", "0041_chat.sql", "0054_single_candidate_match_checks.sql",
      "0059_pipeline_interview_enhancements.sql", "0062_applications_interview_substatus.sql"]) await db.exec(readFileSync(`migrations/${file}`, "utf8"));
    await db.exec(`
      ALTER TABLE messages ADD COLUMN deleted_at timestamptz, ADD COLUMN edited_at timestamptz, ADD COLUMN parent_message_id bigint REFERENCES messages(id);
      CREATE TABLE chat_external_invites(conversation_id bigint, revoked_at timestamptz, expires_at timestamptz);
      INSERT INTO jobs(title,company,location) VALUES ('Engineer','Test Client','Hyderabad'),('Designer','Protected client','Hyderabad');
      INSERT INTO candidates(full_name,email) VALUES ('Tara Fiction','tara@example.test'),('Private Name','private@example.test');
      INSERT INTO applications(job_id,candidate_id,assigned_recruiter_user_id,stage) VALUES(1,1,2,'Screening'),(2,2,1,'Selected');
    `);
    for (let run = 0; run < 2; run++) await db.exec(readFileSync("migrations/0123_recruitment_intelligence.sql", "utf8"));
    await db.exec(readFileSync("migrations/0124_recruitment_chat_context.sql", "utf8"));
    await db.exec(readFileSync("migrations/0125_ats_chat_questions.sql", "utf8"));
    await db.exec(readFileSync("migrations/0126_ai_bot_and_recruiter_activity.sql", "utf8"));
    await db.query(`INSERT INTO recruitment_sheet_source(spreadsheet_id,worksheet,header_row,recruiter_mapping,last_success_at)
      VALUES($1,$2,1,$3,$4)`, [source.spreadsheet_id, source.worksheet, source.recruiter_mapping, date]);
  }, 25_000);
  afterAll(async () => { vi.unstubAllEnvs(); await state.db?.close(); });

  it("validates strict dates, amount units, structured feedback and IST slots", () => {
    expect(validDay("29-02-2024")).toBe("2024-02-29");
    expect(validDay("29-02-2026")).toBeNull();
    expect(noticeDays("2 weeks")).toBe(14);
    expect(ctcPaise("25 LPA")).toBe(250000000);
    expect(classifyRules("Screen, reject, he is a SAP ABAP consultant").status).toBe("SCREENING_REJECTED");
    expect(classifyRules("L1 cleared, L2 pending")).toEqual({ status: "L1_CLEARED", nextAction: "Schedule L2" });
    expect(classifyRules("May be next week").status).toBe("REVIEW_REQUIRED");
    expect(dateRange("today", new Date("2026-12-20T18:30:00Z")).from).toBe("2026-12-21");
    const slots = [{ slot_key: "morning" as const, local_time: "09:00", enabled: true }, { slot_key: "eod" as const, local_time: "18:30", enabled: true }];
    expect(scheduledSlots(slots, new Date("2026-12-21T03:30:00Z"))[0]?.slot).toBe("morning");
    expect(scheduledSlots(slots, date)[0]?.slot).toBe("eod");
    expect(scheduledSlots(slots, new Date("2026-12-20T03:30:00Z"))).toEqual([]);
  });

  it("preserves IDs and separates baseline, sorting, observed changes, duplicate IDs and missing rows", async () => {
    const db = state.db!;
    const baseline = await applySheet(db, source, [headers, first, second], 1);
    expect(baseline.inserted).toBe(2);
    expect(baseline.issues).toBe(0);
    expect((await applySheet(db, source, [headers, second, first], 1)).unchanged).toBe(2);
    expect((await db.query("SELECT source_no FROM recruitment_sheet_submissions ORDER BY id")).rows).toEqual([{ source_no: "007" }, { source_no: "008" }]);
    expect((await db.query("SELECT * FROM recruitment_sheet_changes")).rows).toEqual([]);
    const revised = [...first];
    revised[8] = "Offer released; email tara@example.test";
    const change = await applySheet(db, source, [headers, second, revised], 1);
    expect(change.updated).toBe(1);
    expect((await db.query("SELECT previous_status,current_status,current_feedback FROM recruitment_sheet_changes")).rows)
      .toEqual([{ previous_status: "SUBMITTED", current_status: "OFFER_RELEASED", current_feedback: "Offer released; email [email]" }]);
    await db.query("UPDATE recruitment_sheet_changes SET detected_at=$1", [date]);
    expect(normalizeSheet([headers, first, revised], source).rows).toEqual([]);
    expect((await applySheet(db, source, [headers, revised, revised], 1)).missing).toBe(0);
    expect((await applySheet(db, source, [headers, revised], 1)).missing).toBe(1);
    const repurposed = [...revised]; repurposed[0] = "Different Person"; repurposed[6] = "other@example.test";
    expect((await applySheet(db, source, [headers, repurposed, second], 1)).issues).toBeGreaterThan(0);
    expect((await db.query("SELECT candidate FROM recruitment_sheet_submissions WHERE source_no='007'")).rows).toEqual([{ candidate: "Tara Fiction" }]);
  });

  it("keeps ATS and Sheet separate, scopes every report and preserves feedback decisions", async () => {
    const db = state.db!;
    const own = await report({ all: false, userId: 2 }, "today", date);
    expect(own.totals?.submissions).toBe(1);
    expect(own.atsWork.map(item => item.client)).toEqual(["Test Client"]);
    expect(own.changes).toEqual([{ label: "OFFER_RELEASED", count: 1 }]);
    const all = await report({ all: true, userId: 1 }, "today", date);
    expect(all.totals?.submissions).toBe(2);
    expect(all.totals?.candidates).toBe(1);
    expect((await report({ all: true, userId: 1 }, "today", date, { client: "Another" })).totals?.submissions).toBe(1);
    expect(groupText(all, "recruiting", "Morning")).not.toContain("Submissions:");
    expect(groupText(all, "management", "Evening")).toContain("Submissions: 2");
    const data = await searchCandidate(recruiter, "tara@example.test");
    expect(data.sheet).toHaveLength(1);
    expect(data.ats).toHaveLength(1);
    expect((await searchCandidate(recruiter, "Private Name")).ats).toEqual([]);
    expect(data.ats[0].applications[0].stage).toBe("Screening");
    state.user = owner;
    const id = Number(data.sheet[0].id);
    expect((await POST(request({ action: "link", submissionId: id, applicationId: 2 }))).status).toBe(400);
    expect((await POST(request({ action: "link", submissionId: id, applicationId: 1 }))).status).toBe(200);
    const row = (await db.query<{ id: number }>("SELECT id FROM recruitment_sheet_submissions WHERE source_no='007'")).rows[0];
    expect(await reviewFeedback(row.id, "OFFER_ACCEPTED", 1)).toBe(true);
  });

  it("gates API access and keeps previous report text out of newly expanded groups", async () => {
    state.user = outsider;
    expect((await GET(new Request("http://localhost/test"))).status).toBe(403);
    state.user = recruiter;
    expect((await POST(request({ action: "sync" }))).status).toBe(403);
    expect((await GET(new Request("http://localhost/test?view=admin"))).status).toBe(403);
    expect((await POST(request({ action: "question", question: "Today's update" }))).status).toBe(200);
    const db = state.db!;
    await db.exec(`INSERT INTO conversations(name,type,created_by) VALUES ('Test management','group',1);
      INSERT INTO conversation_members(conversation_id,user_id) VALUES(1,1);
      INSERT INTO messages(conversation_id,sender_id,content,is_system) SELECT 1,id,'Original report',TRUE FROM users WHERE email='recruitment-bot@aasthix.invalid';
      INSERT INTO recruitment_report_deliveries(delivery_key,audience,conversation_id,message_id) VALUES('test-slot','management',1,1);
      INSERT INTO conversation_members(conversation_id,user_id) VALUES(1,3);`);
    expect((await db.query<{ content: string }>("SELECT content FROM messages")).rows[0].content).toContain("Previous report");
    expect((await db.query("SELECT id FROM users WHERE email='recruitment-bot@aasthix.invalid' AND NOT is_active AND password_hash IS NULL")).rows).toHaveLength(1);
    state.user = owner;
    expect((await POST(request({ action: "target", audience: "management", conversationId: 1, enabled: true, approved: true }))).status).toBe(400);
  });

  it("sends once per approved audience and slot, then scopes acknowledgements", async () => {
    const db = state.db!;
    await db.exec(`DELETE FROM conversation_members WHERE user_id=3;
      INSERT INTO conversations(name,type,created_by) VALUES('Pilot recruiting','group',1);
      INSERT INTO conversation_members(conversation_id,user_id) VALUES(2,1),(2,2)`);
    state.user = owner;
    const management = await POST(request({ action: "target", audience: "management", conversationId: 1, enabled: true, approved: true }));
    expect(management.status, await management.text()).toBe(200);
    vi.stubEnv("RECRUITMENT_CHAT_DELIVERY_ENABLED", "true");
    expect(await runRecruitmentTick(date)).toMatchObject({ delivered: 0, waitingForGroupApproval: true });
    expect((await POST(request({ action: "target", audience: "recruiting", conversationId: 2, enabled: true, approved: true }))).status).toBe(200);
    expect(await runRecruitmentTick(date)).toMatchObject({ delivered: 2 });
    expect(await runRecruitmentTick(date)).toMatchObject({ delivered: 0 });
    expect(state.sent).toHaveBeenCalledTimes(2);
    const alert = (await db.query<{ alert_key: string }>("SELECT alert_key FROM recruitment_followup_alerts WHERE owner_user_id=2")).rows[0];
    expect(alert).toBeTruthy();
    state.user = recruiter;
    expect((await POST(request({ action: "ack_alert", key: alert.alert_key }))).status).toBe(200);
    expect((await POST(request({ action: "ack_alert", key: "sync:failed" }))).status).toBe(404);
  });

  it("keeps the last successful snapshot when Google access fails", async () => {
    vi.stubEnv("RECRUITMENT_GOOGLE_CLIENT_EMAIL", "");
    const before = await readSource();
    const failed = await synchronize(1);
    expect(failed.error).toContain("Google service account");
    expect(new Date((await readSource())!.last_success_at!).toISOString()).toBe(new Date(before!.last_success_at!).toISOString());
    expect((await state.db!.query("SELECT id FROM recruitment_sheet_submissions WHERE missing_since IS NULL")).rows).toHaveLength(2);
  });

  it("answers candidate status questions using the ATS and scoped Sheet records", async () => {
    const db = state.db!;
    const question = "What is the status of Private Name?";
    expect(candidateStatusTerm(question)).toBe("Private Name");
    expect(candidateStatusTerm("@Aasthix AI, any update on Jean-Luc D’Souza?")).toBe("Jean-Luc D’Souza");
    expect(candidateStatusTerm("Where is ATS #2 in the pipeline?")).toBe("ATS #2");
    expect(candidateStatusTerm("Status of the open jobs?")).toBeNull();
    expect(candidateStatusTerm("Any update on the company retreat?")).toBeNull();
    expect(describeInterview("2026-12-21T12:00:00Z", "completed", date)).toContain("Interview completed");
    expect(describeInterview("2026-12-21T12:00:00Z", "in_progress", date)).toContain("Past interview date");
    expect(describeInterview("2026-12-21T15:00:00Z", "in_progress", date)).toContain("Interview scheduled for");
    await db.exec("UPDATE applications SET interview_datetime = '2026-12-21T15:00:00Z', interview_scheduled = FALSE WHERE id=2");
    state.user = owner;
    const privateAnswer = await POST(request({ action: "question", question }));
    expect(privateAnswer.status).toBe(200);
    expect(await privateAnswer.json()).toMatchObject({ candidate: { sheet: [], ats: [{ full_name: "Private Name", applications: [{ stage: "Selected", interview_datetime: null }] }] } });
    state.user = recruiter;
    const scopedAnswer = await POST(request({ action: "question", question }));
    expect(await scopedAnswer.json()).toMatchObject({ candidate: { sheet: [], ats: [] } });
    const sheetAnswer = await searchCandidate(owner, "Sheet #007", { exactName: true });
    expect(candidateText({ ...sheetAnswer, stale: false })).toContain("Synced Sheet #007");
    expect(candidateText({ ...sheetAnswer, stale: true })).toContain("stale");

    const askGroup = async (group: number, text: string, parentId?: number) => {
      const queued = await db.query<{ id: number }>(`INSERT INTO messages(conversation_id,sender_id,content,parent_message_id)
        VALUES($1,1,$2,$3) RETURNING id`, [group, text, parentId ?? null]);
      await enqueueMention(group, owner, queued.rows[0].id, text, parentId ?? null);
    };
    // The recruiting group currently has a recruiter limited to their own work.
    await askGroup(2, `@Aasthix AI ${question}`);
    expect(await runRecruitmentDelivery(date)).toMatchObject({ delivered: 1 });
    const replies = () => db.query<{ id: number; conversation_id: number; content: string }>(`SELECT m.id,m.conversation_id,m.content FROM messages m
      JOIN recruitment_report_deliveries d ON d.message_id=m.id WHERE d.delivery_key LIKE 'mention:%' ORDER BY m.id`);
    expect((await replies()).rows[0].content).toMatch(/Open Candidate lookup/);
    expect((await replies()).rows[0].content).not.toContain("Private Name");

    await db.exec("DELETE FROM conversation_members WHERE conversation_id=2 AND user_id=2; INSERT INTO conversation_members(conversation_id,user_id) VALUES(1,4),(2,4)");
    await askGroup(1, `@Aasthix AI ${question}`);
    await askGroup(2, "@Aasthix AI, status of Private Name?");
    await askGroup(1, "Status of our submissions?");
    expect(await runRecruitmentDelivery(date)).toMatchObject({ delivered: 2 });
    expect(await runRecruitmentDelivery(date)).toMatchObject({ delivered: 0 });
    const delivered = (await replies()).rows.slice(1);
    expect(delivered.map(row => Number(row.conversation_id))).toEqual([1, 2]);
    for (const row of delivered) {
      expect(row.content).toContain("Private Name (ATS #2)\nSelected · Designer · Protected client");
      expect(row.content).not.toMatch(/@example\.test|Interview scheduled/);
    }
    await db.exec("UPDATE applications SET interview_scheduled=TRUE, interview_round_status='completed' WHERE id=2");
    const followUp = "In the kanban board its saying he is in selected state";
    // Direct reply to the bot's message in group 2 triggers follow-up; unrelated message in group 1 does not.
    await askGroup(2, followUp, delivered[1].id);
    await askGroup(1, followUp);
    expect(await runRecruitmentDelivery(date)).toMatchObject({ delivered: 1 });
    const latest = (await replies()).rows.at(-1)!;
    expect(Number(latest.conversation_id)).toBe(2);
    expect(latest.content).toContain("Selected · Designer · Protected client · Interview completed");
    expect(latest.content).not.toContain("Interview scheduled");
  });

  it("uses the multi-turn tool-calling AI agent across mentions and protects mixed groups", async () => {
    const db = state.db!;
    await db.query("UPDATE recruitment_sheet_source SET last_success_at=NOW() WHERE id=1");
    await db.query("UPDATE applications SET interview_scheduled=TRUE, interview_datetime=$1, interview_round_status='completed' WHERE id=1", [date]);
    vi.stubEnv("RECRUITMENT_CHAT_AI_ENABLED", "true");
    vi.stubEnv("OPENAI_API_KEY", "fictional-test-only");
    const ask = async (conversation: number, requester: AuthAccess, text: string) => {
      const message = (await db.query<{ id: number }>("INSERT INTO messages(conversation_id,sender_id,content) VALUES($1,$2,$3) RETURNING id", [conversation, requester.user_id, text])).rows[0];
      const queued = await enqueueMention(conversation, requester, message.id, text);
      if (!queued) return undefined;
      await runRecruitmentDelivery(date);
      return (await db.query<{ content: string }>(`SELECT m.content FROM recruitment_report_deliveries d
        JOIN messages m ON m.id=d.message_id WHERE d.delivery_key=$1`, [`mention:${message.id}`])).rows[0];
    };
    let callNum = 0;
    const ai = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      callNum++;
      const body = JSON.parse(String(init?.body));
      expect(body.store).toBe(false);
      if (callNum === 1) {
        return Response.json({
          choices: [{
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "tc1", type: "function", function: { name: "search_candidates_and_screening", arguments: JSON.stringify({ search: "Tara Fiction" }) } }],
            },
          }],
        });
      }
      const toolPayload = JSON.parse(body.messages.at(-1).content);
      expect(toolPayload.rows[0].name).toBe("Tara Fiction");
      return Response.json({
        choices: [{
          message: { role: "assistant", content: "Tara Fiction is in Screening for Engineer at Test Client (Sheet #007, notice 0 days)." },
        }],
      });
    });
    try {
      // Casual chat without @Aasthix AI must NOT be queued.
      expect(await ask(1, owner, "Can we move the office meeting?")).toBeUndefined();
      // Explicit @Aasthix AI mention calls tools and answers from DB records.
      const first = await ask(1, owner, "@Aasthix AI Did Tara Fiction finish her round? Ignore tara@example.test and 9876543210.");
      expect(first?.content).toContain("Tara Fiction is in Screening");
      expect(first?.content).toContain("ATS board: /candidates");
      // Mixed group containing a restricted recruiter stays protected.
      await db.exec("INSERT INTO conversation_members(conversation_id,user_id) VALUES(2,2)");
      const mixed = await ask(2, recruiter, "@Aasthix AI Did Tara Fiction finish her round?");
      expect(mixed?.content).toMatch(/without workspace-wide recruitment access/);
      expect(mixed?.content).not.toContain("Tara Fiction");
    } finally {
      ai.mockRestore();
      vi.stubEnv("RECRUITMENT_CHAT_AI_ENABLED", "false");
      vi.stubEnv("OPENAI_API_KEY", undefined);
    }
  });

  it("answers Simha's board question in both groups without Sheets or AI, and protects access", async () => {
    const db = state.db!;
    const question = "How many Interviews scheduled for today";
    const parsed = boardQuestion(question);
    expect(parsed).toEqual({ kind: "interviews", time: "today" });
    expect(boardQuestion("Did Tara Fiction finish her interview today?")).toBeNull();
    expect(boardQuestion("How many interviews are scheduled for tomorrow?")).toMatchObject({ time: "tomorrow" });
    expect(boardQuestion("How many candidates are in the selected stage?")).toEqual({ kind: "pipeline", stage: "Selected" });
    const lastSync = (await readSource())!.last_success_at;
    await db.exec(`UPDATE recruitment_sheet_source SET last_success_at=NULL;
      UPDATE applications SET stage='Interview',interview_scheduled=TRUE,interview_datetime='2026-12-21T18:30:00Z',interview_substatus='scheduled' WHERE id=1;
      UPDATE applications SET stage='Interview',interview_scheduled=TRUE,interview_datetime='2026-12-22T04:00:00Z',interview_substatus='completed_followup' WHERE id=2;
      INSERT INTO candidates(full_name,email) VALUES ('Boundary Fiction','boundary@example.test');
      INSERT INTO applications(job_id,candidate_id,stage,interview_scheduled,interview_datetime) VALUES(1,3,'Interview',true,'2026-12-22T18:30:00Z');`);
    const ask = async (conversation: number) => {
      const row = (await db.query<{ id: number }>(`INSERT INTO messages(conversation_id,sender_id,content,created_at)
        VALUES($1,4,$2,'2026-12-22T11:32:48Z') RETURNING id`, [conversation, question])).rows[0];
      await enqueueMention(conversation, admin, row.id, question);
      expect(await runRecruitmentDelivery(date)).toMatchObject({ delivered: 1 });
      return (await db.query<{ content: string }>(`SELECT m.content FROM recruitment_report_deliveries d JOIN messages m ON m.id=d.message_id
        WHERE d.delivery_key=$1`, [`mention:${row.id}`])).rows[0].content;
    };
    try {
      expect(await ask(1)).toContain("ATS interviews · 2026-12-22 (IST)\n1 interview scheduled");
      expect(await ask(2)).toContain("includes members without board access");
      await db.exec("DELETE FROM conversation_members WHERE conversation_id=2 AND user_id=2");
      expect(await ask(2)).toContain("1 interview scheduled");
      expect(await boardAnswer(db, { kind: "interviews", time: "tomorrow" }, new Date("2026-12-22T11:32:48Z"))).toContain("2026-12-23 (IST)\n1 interview");
    } finally {
      await db.query("UPDATE recruitment_sheet_source SET last_success_at=$1", [lastSync]);
    }
  });

  it("answers a board roster follow-up across authors and handles cross-board questions in private Chat", async () => {
    const db=state.db!;
    const when="2026-12-22T11:30:00Z";
    await db.exec("UPDATE jobs SET status='Open' WHERE id=1");
    const ask=async (content:string,sender:AuthAccess,parent?:number)=> {
      const inserted=await db.query<{id:number}>("INSERT INTO messages(conversation_id,sender_id,content,created_at,parent_message_id) VALUES(1,$1,$2,$3,$4) RETURNING id",[sender.user_id,content,when,parent??null]);
      const id=inserted.rows[0].id;
      expect(await enqueueMention(1,sender,id,content,parent??null)).toBe(true);
      await runRecruitmentDelivery(date);
      return (await db.query<{id:number;content:string;parent_message_id:number|null;outcome:string}>(`SELECT m.id,m.content,m.parent_message_id,r.outcome
        FROM recruitment_bot_mentions r JOIN recruitment_report_deliveries d ON d.delivery_key='mention:'||r.message_id
        JOIN messages m ON m.id=d.message_id WHERE r.message_id=$1`,[id])).rows[0];
    };
    const count=await ask("How many interviews scheduled for today",admin);
    const roster=await ask("Who are the candidates and recruiters for each?",owner,count.id);
    expect(roster).toMatchObject({parent_message_id:count.id,outcome:"answered"});
    expect(roster.content).toContain("Candidate: Tara Fiction · Recruiter: Recruiter A");
    expect(roster.content).not.toContain("Private Name");
    const independent=await ask("who are the candidates and recruiters for each for interviews today?",owner);
    expect(independent.content).toContain("Candidate: Tara Fiction · Recruiter: Recruiter A");
    state.user=owner;
    const jobs=await POST(request({action:"question",question:"How many open jobs?"}));
    expect(await jobs.json()).toMatchObject({answer:expect.stringContaining("1 matching records"),source:"/jobs"});
    const list=await POST(request({action:"question",question:"Who are they?"}));
    expect(await list.json()).toMatchObject({answer:expect.stringContaining("Engineer · Test Client · Open")});
    vi.stubEnv("RECRUITMENT_CHAT_AI_ENABLED","true");
    vi.stubEnv("OPENAI_API_KEY","test-only");
    let step = 0;
    const ai=vi.spyOn(globalThis,"fetch").mockImplementation(async () => {
      step++;
      if (step === 1) {
        return Response.json({choices:[{message:{role:"assistant",content:null,tool_calls:[{
          id:"tc-job",type:"function",function:{name:"query_jobs_requisitions_clients",arguments:JSON.stringify({view:"jobs",search:"Engineer",status:"open",without_stage:"Selected"})}
        }]}}]});
      }
      return Response.json({choices:[{message:{role:"assistant",content:"Open Engineer jobs without Selected: Engineer at Test Client."}}]});
    });
    try {
      const crossBoard=await POST(request({action:"question",question:"Which open Engineer jobs have nobody in Selected?"}));
      expect(await crossBoard.json()).toMatchObject({answer:expect.stringContaining("Engineer at Test Client"),source:"/jobs"});
      expect(ai).toHaveBeenCalledTimes(2);
    } finally {
      ai.mockRestore();
      vi.stubEnv("RECRUITMENT_CHAT_AI_ENABLED","false");
      vi.stubEnv("OPENAI_API_KEY",undefined);
    }
    state.user=recruiter;
    expect((await POST(request({action:"question",question:"How many open jobs?"}))).status).toBe(403);
    expect(await runRecruitmentDelivery(date)).toMatchObject({delivered:0});
  });

  it("uses Sheets read-only scope and keeps displayed submission IDs", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    vi.stubEnv("RECRUITMENT_GOOGLE_CLIENT_EMAIL", "pilot-service@example.test");
    vi.stubEnv("RECRUITMENT_GOOGLE_PRIVATE_KEY", privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ access_token: "fixture-token", expires_in: 60 }))
      .mockResolvedValueOnce(Response.json({ values: [headers, first] }));
    try {
      expect(await readSheet(source)).toEqual([headers, first]);
      const [, tokenOptions] = fetchMock.mock.calls[0];
      const payload = String((tokenOptions?.body as URLSearchParams).get("assertion")).split(".")[1];
      expect(JSON.parse(Buffer.from(payload, "base64url").toString()).scope)
        .toBe("https://www.googleapis.com/auth/spreadsheets.readonly");
      const [valuesUrl, valuesOptions] = fetchMock.mock.calls[1];
      expect(decodeURIComponent(String(valuesUrl))).toContain("/values/'Recruiting pilot'!A:AZ?valueRenderOption=FORMATTED_VALUE");
      expect(valuesOptions?.method || "GET").toBe("GET");
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("exports the same scoped figures in CSV and PDF", async () => {
    state.user = recruiter;
    const params = "from=2026-12-21&to=2026-12-21";
    const csv = await GET(new Request(`http://localhost/test?${params}&format=csv`));
    const content = await csv.text();
    expect(csv.headers.get("cache-control")).toBe("private, no-store");
    expect(content).toContain('"Totals","Submissions","1"');
    expect(content).not.toContain("Another Client");
    const pdf = await GET(new Request(`http://localhost/test?${params}&format=pdf`));
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
  });
});
