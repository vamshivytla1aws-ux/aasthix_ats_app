import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthAccess } from "@/lib/rbac";
import { withCostControlledModel } from "@/lib/ai/modelConfig";
import { applyStrictMetricPolicy } from "@/lib/hrAssistant/policy";
import { executeAiTool, resolveIstDateRange } from "@/lib/recruitmentIntelligence/aiTools";
import { runRecruitmentAgent } from "@/lib/recruitmentIntelligence/aiAgent";
import { buildRecruiterSheetTemplateCsv, dailyActivityToCsv, getDailyRecruiterActivity } from "@/lib/recruitmentIntelligence/dailyActivity";
import { normalizeSheet, type Source } from "@/lib/recruitmentIntelligence/sheet";
import { parseCsv } from "@/lib/hrms/csv";

const owner: AuthAccess = {
  user_id: 1,
  email: "owner@test.local",
  role: "workspace_owner",
  access_scope: "all",
  permissions: {
    "candidates.view": true,
    "jobs.view": true,
    "pipeline.view": true,
    "interviews.view": true,
    "approvals.manage": true,
    "analytics.view": true,
    "chat.view": true,
  },
};

const recruiter: AuthAccess = {
  user_id: 2,
  email: "recruiter@test.local",
  role: "recruiter",
  access_scope: "own",
  permissions: {
    "candidates.view": true,
    "jobs.view": true,
    "pipeline.view": true,
    "interviews.view": true,
    "chat.view": true,
  },
};

describe("Aasthix AI Bot 6-domain tools, agent & recruiter sheet", () => {
  let db: PGlite;
  const now = new Date("2026-12-22T06:30:00Z"); // 2026-12-22 12:00 IST

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(readFileSync("migrations/0001_init_ats.sql", "utf8"));
    await db.exec(`
      ALTER TABLE users ADD COLUMN is_active boolean DEFAULT TRUE, ADD COLUMN access_scope text DEFAULT 'own', ADD COLUMN password_hash text;
      CREATE TABLE user_permissions(user_id bigint REFERENCES users(id), permission_key text, allowed boolean);
      ALTER TABLE applications ADD COLUMN assigned_recruiter_user_id bigint, ADD COLUMN stage text;
      ALTER TABLE candidates ADD COLUMN IF NOT EXISTS skills text;
      INSERT INTO users(email,full_name,role,access_scope) VALUES ('owner@test.local','Owner','workspace_owner','all'),('recruiter@test.local','Priya Recruiter','recruiter','own');
    `);
    for (const file of [
      "0009_vendors_and_job_vendor_id.sql",
      "0013_applications_interview_schedule.sql",
      "0027_clients_spoc_and_renewals.sql",
      "0034_applications_interview_ops.sql",
      "0035_screening_workflow.sql",
      "0038_disposition_audit.sql",
      "0039_approval_requests.sql",
      "0040_job_team.sql",
      "0041_chat.sql",
      "0059_pipeline_interview_enhancements.sql",
      "0062_applications_interview_substatus.sql",
      "0071_selected_pipeline_onboarding.sql",
      "0092_ai_interviews.sql",
      "0123_recruitment_intelligence.sql",
      "0124_recruitment_chat_context.sql",
      "0125_ats_chat_questions.sql",
      "0126_ai_bot_and_recruiter_activity.sql",
    ]) {
      await db.exec(readFileSync(`migrations/${file}`, "utf8"));
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS sla_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        stale_in_stage_days INTEGER NOT NULL DEFAULT 7,
        interview_overdue_hours INTEGER NOT NULL DEFAULT 2
      );
      INSERT INTO sla_settings (id, stale_in_stage_days, interview_overdue_hours) VALUES (1, 7, 2) ON CONFLICT DO NOTHING;
    `);
    await db.exec(`
      INSERT INTO vendors(name, email, created_by_user_id, agreement_end_date) VALUES ('Acme Tech','hr@acme.test',1,'2027-01-15');
      INSERT INTO client_contacts(client_id, name, designation, email) VALUES (1, 'Kiran SPOC', 'VP Eng', 'kiran@acme.test');
      INSERT INTO jobs(title, company, location, status, vendor_id, created_by_user_id)
        VALUES ('React Engineer','Acme Tech','Hyderabad','Open',1,2),
               ('Secret Role','Private Corp','Bengaluru','Open',NULL,1);
      INSERT INTO candidates(full_name, email, location, skills, created_by_user_id, created_at)
        VALUES ('Arjun Dev','arjun@test.local','Hyderabad','React, TypeScript',2,'2026-12-22T05:00:00Z'),
               ('Meera Secret','meera@test.local','Bengaluru','Go',1,'2026-12-22T05:00:00Z');
      INSERT INTO applications(job_id, candidate_id, assigned_recruiter_user_id, created_by_user_id, stage, source, interview_scheduled, interview_datetime, interview_substatus, created_at, updated_at)
        VALUES (1,1,2,2,'Interview','LinkedIn',TRUE,'2026-12-22T10:00:00Z','scheduled','2026-12-22T05:10:00Z',NOW() - INTERVAL '10 days'),
               (2,2,1,1,'Selected','Referral',FALSE,NULL,NULL,'2026-12-22T05:10:00Z',NOW());
      INSERT INTO screening_tests(application_id, candidate_id, job_id, created_by_user_id, access_token, status, expires_at, score, feedback, created_at)
        VALUES (1,1,1,2,'tok-1','submitted',NOW()+INTERVAL '2 days',88,'Strong React fundamentals','2026-12-22T05:15:00Z');
      INSERT INTO approval_requests(job_id, requester_id, approver_id, status, notes)
        VALUES (1,2,1,'pending','Urgent Q1 backfill');
      INSERT INTO application_stage_history(application_id, from_stage, to_stage, changed_by_user_id, source, created_at)
        VALUES (1,'Applied','Screening',2,'bulk_stage','2026-12-22T05:20:00Z'),
               (1,'Screening','Interview',2,'applications_patch','2026-12-22T05:40:00Z');
      INSERT INTO application_onboarding_packets(application_id, candidate_id, sent_by_user_id, access_token, status)
        VALUES (2,2,1,'onb-1','submitted');
      INSERT INTO ai_interviews(job_id, candidate_id, application_id, created_by_user_id, secure_token_hash, status, title, expires_at, overall_score, ai_recommendation, created_at)
        VALUES (1,1,1,2,'hash-ai-1','COMPLETED','React AI Round',NOW()+INTERVAL '5 days',84.5,'STRONG_HIRE','2026-12-22T05:30:00Z');
    `);
  }, 25_000);

  afterAll(async () => {
    await db?.close();
  });

  it("controls reasoning effort for GPT-5.4 and GPT-5.6 models", () => {
    expect(withCostControlledModel({ temperature: 0.2, max_completion_tokens: 200 }, "gpt-5.4-mini"))
      .toMatchObject({ model: "gpt-5.4-mini", reasoning_effort: "none" });
    expect(withCostControlledModel({ temperature: 0.2 }, "gpt-5.6-luna"))
      .not.toHaveProperty("temperature");
  });

  it("preserves list intent in hrAssistant policy while keeping counts", () => {
    const base = { kind: "query" as const, entity: "applications" as const, intent_summary: "t", filters: {} };
    expect(applyStrictMetricPolicy(base, "list selected candidates").analytics).toBeUndefined();
    expect(applyStrictMetricPolicy(base, "how many selected this week?").analytics?.metric).toBe("count");
  });

  it("parses custom IST date ranges", () => {
    expect(resolveIstDateRange("last 7 days", null, null, now)).toEqual({ from: "2026-12-16", to: "2026-12-22", label: "2026-12-16 to 2026-12-22" });
    expect(resolveIstDateRange(null, "2026-12-25", "2026-12-25", now)).toEqual({ from: "2026-12-25", to: "2026-12-25", label: "2026-12-25" });
  });

  it("covers all 6 ATS domains with RBAC row-level scoping", async () => {
    const ownerCtx = { db, access: owner, surface: "private" as const, askedAt: now };
    const recCtx = { db, access: recruiter, surface: "private" as const, askedAt: now };

    // 1. Candidates & screening (score + feedback + SQL screening_status filter accuracy)
    const cand = await executeAiTool("search_candidates_and_screening", { skills: "React", min_screening_score: 80 }, recCtx);
    expect(cand.total).toBe(1);
    expect((cand.rows[0].screening_tests as { score: number }[])[0].score).toBe(88);
    expect((await executeAiTool("search_candidates_and_screening", { search: "Meera" }, recCtx)).total).toBe(0);
    const pendingScreen = await executeAiTool("search_candidates_and_screening", { screening_status: "pending" }, ownerCtx);
    expect(pendingScreen.total).toBe(0);
    expect(pendingScreen.rows).toHaveLength(0);

    // 2. Jobs (with owner + recruiters), requisitions & clients/SPOC (merges vendors + jobs.company when vendor_id is null; clamps limit=100)
    const clients = await executeAiTool("query_jobs_requisitions_clients", { view: "clients", limit: 100 }, ownerCtx);
    expect(clients.rows.find((c) => c.name === "Acme Tech")).toMatchObject({ name: "Acme Tech", open_jobs: 1 });
    expect(clients.rows.find((c) => c.name === "Private Corp")).toMatchObject({ name: "Private Corp", open_jobs: 1, source: "jobs.company" });
    expect((clients.rows.find((c) => c.name === "Acme Tech")?.spocs as { name: string }[])[0].name).toBe("Kiran SPOC");
    const jobsList = await executeAiTool("query_jobs_requisitions_clients", { view: "jobs", status: "open" }, ownerCtx);
    expect(jobsList.rows.find((j) => j.title === "React Engineer")).toMatchObject({ owner: "Priya Recruiter", recruiters: ["Priya Recruiter"] });
    const reqs = await executeAiTool("query_jobs_requisitions_clients", { view: "requisitions", status: "pending" }, ownerCtx);
    expect(reqs.rows[0]).toMatchObject({ title: "React Engineer", requester: "Priya Recruiter", status: "pending" });

    // 3. Pipeline & ownership (recruiter filter + stale SLA)
    const pipe = await executeAiTool("query_pipeline_and_ownership", { mode: "list", recruiter: "Priya" }, ownerCtx);
    expect(pipe.total).toBe(1);
    const stale = await executeAiTool("query_pipeline_and_ownership", { mode: "stale", stale_days: 7 }, ownerCtx);
    expect(stale.total).toBe(1);

    // 4. Interviews & AI interviews
    const ints = await executeAiTool("query_interviews", { mode: "both", period: "today", status: "scheduled" }, ownerCtx);
    expect(ints.rows.some((r) => r.kind === "ats_interview" && r.candidate === "Arjun Dev")).toBe(true);
    expect(ints.rows.some((r) => r.kind === "ai_interview" && r.recommendation === "STRONG_HIRE")).toBe(true);

    // 5. Offers/joining falls back cleanly to ATS when Sheet is not synced
    const offers = await executeAiTool("query_offers_joining_and_analytics", { mode: "offers_joining" }, ownerCtx);
    expect(offers.total).toBe(1);
    expect(offers.rows[0]).toMatchObject({ source: "ats", candidate: "Meera Secret", onboarding_status: "submitted" });
    expect(offers.freshnessNote).toMatch(/ATS Selected/);

    // 6. Daily recruiter activity uses application_stage_history
    const act = await executeAiTool("query_recruiter_activity", { period: "today", recruiter: "Priya" }, ownerCtx);
    expect(act.rows[0]).toMatchObject({ recruiter: "Priya Recruiter", candidates_added: 1, submissions: 1, stage_moves: 2 });
  });

  it("emits live agent phases and handles timeouts without silent nulls", async () => {
    vi.stubEnv("RECRUITMENT_CHAT_AI_ENABLED", "true");
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    const phases: string[] = [];
    let call = 0;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      call++;
      if (call === 1) {
        return Response.json({
          choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "query_pipeline_and_ownership", arguments: JSON.stringify({ mode: "summary" }) } }] } }],
        });
      }
      return Response.json({ choices: [{ message: { role: "assistant", content: "2 applications total across Interview (1) and Selected (1)." } }] });
    });
    try {
      const res = await runRecruitmentAgent({
        question: "Give me the pipeline summary",
        history: [],
        context: { db, access: owner, surface: "private", askedAt: now },
        onPhase: (phase) => { phases.push(phase); },
      });
      expect(res.ok).toBe(true);
      expect(phases).toEqual(["understanding", "querying", "drafting"]);
      if (res.ok) expect(res.reply).toContain("Interview (1)");

      spy.mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));
      const timeoutRes = await runRecruitmentAgent({
        question: "Anything",
        history: [],
        context: { db, access: owner, surface: "private", askedAt: now },
      });
      expect(timeoutRes).toMatchObject({ ok: false, errorCode: "timeout" });
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("generates a Sheet template CSV that parses cleanly through normalizeSheet and formula-safe daily activity CSV", async () => {
    vi.stubEnv("RECRUITMENT_IDENTITY_SECRET", "test-key-for-template-csv-validation-only-32chars");
    try {
      const csv = buildRecruiterSheetTemplateCsv("2026-12-22").replace(/^\uFEFF/, "");
      const parsedRows = parseCsv(csv);
      const src: Source = {
        spreadsheet_id: "template_test_sheet",
        worksheet: "Sheet1",
        header_row: 1,
        column_mapping: {},
        recruiter_mapping: { "Recruiter Example": 2 },
        sync_enabled: false,
        interval_minutes: 5,
        last_attempt_at: null,
        last_success_at: null,
      };
      const normalized = normalizeSheet(parsedRows, src);
      expect(normalized.rows).toHaveLength(2);
      expect(normalized.issues).toHaveLength(0);

      const activity = await getDailyRecruiterActivity({ from: "2026-12-22", to: "2026-12-22", all: true, userId: 1, db });
      const priya = activity.rows.find((r) => r.recruiter === "Priya Recruiter")!;
      expect(priya).toMatchObject({ recruiter: "Priya Recruiter", candidates_added: 1, submissions: 1, stage_moves: 2, screening_sent: 1 });
      const exported = dailyActivityToCsv("2026-12-22", "2026-12-22", [
        { ...priya, recruiter: "=SUM(1,1)" },
      ]);
      expect(exported).toContain("'=SUM(1,1)");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
