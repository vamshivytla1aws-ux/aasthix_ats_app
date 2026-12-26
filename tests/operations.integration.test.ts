
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { currentInterviewAlert } from "@/lib/currentInterviewAlert";

const state = vi.hoisted(() => ({
  db: null as PGlite | null,
  access: { user_id: 1, email: "owner@example.test", role: "workspace_owner", access_scope: "all",
    permissions: {
      "jobs.view": true,
      "pipeline.view": true,
      "pipeline.manage": true,
      "analytics.view": true,
      "more_modules.view": true,
    } },
}));
vi.mock("@/lib/db", () => ({
  query: async (sql: string, params?: unknown[]) => {
    const result = await state.db!.query(sql, params);
    return { rows: result.rows, rowCount: result.rows.length };
  },
}));
vi.mock("@/lib/rbac", () => ({
  getAuthAccess: async () => state.access,
  requirePermission: async () => ({ ok: true, access: state.access }),
}));
import { GET as overview } from "@/app/api/analytics/overview/route";
import { GET as jobs } from "@/app/api/analytics/jobs/route";
import { GET as pipeline } from "@/app/api/analytics/pipeline/route";
import { GET as sources } from "@/app/api/analytics/sources/route";
import { GET as recruiters } from "@/app/api/analytics/recruiters/route";
import { GET as workload } from "@/app/api/recruiter/workload/route";
import { GET as notes } from "@/app/api/pipeline/sticky-notes/route";
import { PATCH as updateNote } from "@/app/api/pipeline/sticky-notes/[noteId]/route";

const range = "from=2026-12-20&to=2026-12-20";
const request = (qs = range) => new Request("http://localhost/test?" + qs);

describe("operations use the same records and period", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (id int PRIMARY KEY, full_name text, email text, is_active boolean DEFAULT true);
      CREATE TABLE jobs (id int PRIMARY KEY, title text, company text, status text, created_by_user_id int, created_at timestamptz, updated_at timestamptz);
      CREATE TABLE job_team (job_id int, user_id int, role text);
      CREATE TABLE candidates (id int PRIMARY KEY, source text);
      CREATE TABLE applications (id int PRIMARY KEY, candidate_id int, job_id int, assigned_recruiter_user_id int,
        stage text, source text, created_at timestamptz, updated_at timestamptz, interview_scheduled boolean, interview_datetime timestamptz,
        interview_substatus text, interview_no_show boolean DEFAULT false);
      CREATE TABLE pipeline_board_sticky_notes (id int, author_user_id int, content text, color text, pos_x int, pos_y int,
        z_index int, board_column text, is_pinned boolean, visibility text, created_at timestamptz, updated_at timestamptz);
      INSERT INTO users VALUES (1,'Owner','owner@example.test',true),(2,'Assigned recruiter','recruiter@example.test',true);
      INSERT INTO jobs VALUES (10,'Engineer','Client','Open',1,'2026-12-01','2026-12-01');
      INSERT INTO candidates VALUES (10,'Referral'),(20,'Careers');
      INSERT INTO applications VALUES
        (1,10,10,2,'Applied','Referral','2026-12-19T18:29:59Z','2026-12-19T18:29:59Z',false,null,null,false),
        (2,10,10,2,'Screening','Referral','2026-12-19T18:30:00Z','2026-12-19T18:30:00Z',false,null,null,false),
        (3,20,10,2,'Selected','Careers','2026-12-20T18:29:59Z','2026-12-20T18:29:59Z',false,null,null,false),
        (4,20,10,2,'Applied','Careers','2026-12-20T18:30:00Z','2026-12-20T18:30:00Z',false,null,null,false);
      INSERT INTO pipeline_board_sticky_notes (id,author_user_id,content,visibility) VALUES
        (1,2,'Private','private'),(2,2,'Team','team');
    `);
  }, 20_000);
  afterAll(async () => { await state.db?.close(); });

  it("uses inclusive IST days matching Summary, Jobs, Pipeline, Sources, and recruiter drill-down", async () => {
    const responses = await Promise.all([overview(request()), jobs(request()), pipeline(request()),
      sources(request()), recruiters(request()), workload(request()), workload(request(range + "&user_id=2"))]);
    expect(responses.map(response => response.status)).toEqual(Array(7).fill(200));
    const [summary, jobList, stages, sourceList, attribution, work, drill] = await Promise.all(responses.map(response => response.json()));
    expect(summary.summary.total_jobs).toBe(1);
    expect(summary.summary.total_applications).toBe(2);
    expect(jobList.jobs[0].total).toBe(2);
    expect(stages.stage_counts).toMatchObject({ Screening: 1, Selected: 1 });
    expect(sourceList.sources.reduce((total: number, row: { total: number }) => total + row.total, 0)).toBe(2);
    expect(attribution.recruiters.find((row: { user_id: number }) => row.user_id === 2).candidates_submitted).toBe(2);
    expect(work.recruiters.find((row: { user_id: number }) => row.user_id === 2).total_applications).toBe(2);
    expect(drill.jobs[0].total_applications).toBe(2);
    expect((await overview(request("from=2026-02-30"))).status).toBe(400);
  });

  it("keeps another person's private note out of the board and prevents editing it", async () => {
    expect((await (await notes()).json()).notes.map((row: { id: number }) => row.id)).toEqual([2]);
    const patch = new Request("http://localhost/test", { method: "PATCH", body: JSON.stringify({content:"should fail"}) });
    expect((await updateNote(patch, { params: { noteId: "1" } })).status).toBe(404);
  });

  it("shows only the current interview reminder for the same application", async () => {
    const result = await state.db!.query(`
      WITH app AS (SELECT 'Interview' AS stage, TRUE AS interview_scheduled,
        'scheduled' AS interview_substatus, NOW() - INTERVAL '10 minutes' AS interview_datetime),
      al AS (SELECT type, (SELECT interview_datetime FROM app) + INTERVAL '1 hour' AS expires_at
        FROM (VALUES ('ongoing'), ('upcoming')) AS types(type))
      SELECT type FROM al CROSS JOIN app WHERE ${currentInterviewAlert("al", "app")}
    `);
    expect(result.rows).toEqual([{ type: "ongoing" }]);
  });
});
