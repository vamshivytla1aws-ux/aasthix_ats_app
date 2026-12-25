import { z } from "zod";
import { query } from "../db";
import type { AuthAccess } from "../rbac";
import { candidateAccessPredicate, jobAccessPredicate } from "../dataScope";
import { indiaTime, offsetDay } from "./domain";
import { canSeeAll, freshness } from "./report";
import { readSource, type Sql } from "./sync";

export type ToolSource = { label: string; href: string };

export type ToolResult = {
  tool: string;
  summary: string;
  total: number;
  rows: Record<string, unknown>[];
  truncated: boolean;
  sources: ToolSource[];
  freshnessNote?: string;
  entityRefs?: Record<string, unknown>;
};

export type ToolExecutionContext = {
  db: Sql;
  access: AuthAccess;
  surface: "private" | "group";
  askedAt: Date;
  previousContext?: Record<string, unknown> | null;
};

const MAX_ROWS = 25;

const atsPredicate = (alias: string, allParam: string, userParam: string) => `(
  ${allParam}::boolean OR ${alias}.created_by_user_id=${userParam}::bigint OR ${alias}.assigned_recruiter_user_id=${userParam}::bigint
  OR EXISTS (SELECT 1 FROM users u JOIN job_team jt ON jt.user_id=u.id WHERE u.id=${userParam}::bigint AND u.access_scope='team' AND jt.job_id=${alias}.job_id)
)`;

function isCompatError(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code === "42P01" || code === "42703";
}

async function safeQuery<T = Record<string, unknown>>(
  db: Sql,
  sql: string,
  params: unknown[] = []
): Promise<{ rows: T[]; missing: boolean }> {
  try {
    const out = await db.query(sql, params);
    return { rows: out.rows as T[], missing: false };
  } catch (error) {
    if (isCompatError(error)) return { rows: [], missing: true };
    throw error;
  }
}

export function resolveIstDateRange(
  period: string | null | undefined,
  dateFrom: string | null | undefined,
  dateTo: string | null | undefined,
  now: Date
): { from: string; to: string; label: string } | null {
  const iso = (v?: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null);
  const f = iso(dateFrom);
  const t = iso(dateTo);
  if (f && t) return { from: f, to: t, label: f === t ? f : `${f} to ${t}` };
  if (f) return { from: f, to: f, label: f };
  const raw = (period || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  if (!raw || raw === "all" || raw === "any") return null;
  const { day, weekday } = indiaTime(now);
  const monday = offsetDay(day, -((weekday + 6) % 7));
  if (raw === "today") return { from: day, to: day, label: day };
  if (raw === "tomorrow") {
    const d = offsetDay(day, 1);
    return { from: d, to: d, label: d };
  }
  if (raw === "yesterday") {
    const d = offsetDay(day, -1);
    return { from: d, to: d, label: d };
  }
  if (raw === "this week") return { from: monday, to: offsetDay(monday, 6), label: `${monday} to ${offsetDay(monday, 6)}` };
  if (raw === "next week") {
    const s = offsetDay(monday, 7);
    return { from: s, to: offsetDay(s, 6), label: `${s} to ${offsetDay(s, 6)}` };
  }
  if (raw === "last week" || raw === "previous week") {
    const s = offsetDay(monday, -7);
    return { from: s, to: offsetDay(s, 6), label: `${s} to ${offsetDay(s, 6)}` };
  }
  if (raw === "this month") {
    const from = `${day.slice(0, 7)}-01`;
    const end = new Date(`${from}T00:00:00Z`);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    const to = end.toISOString().slice(0, 10);
    return { from, to, label: `${from} to ${to}` };
  }
  if (raw === "last month" || raw === "previous month") {
    const thisStart = `${day.slice(0, 7)}-01`;
    const lastEnd = offsetDay(thisStart, -1);
    const lastStart = `${lastEnd.slice(0, 7)}-01`;
    return { from: lastStart, to: lastEnd, label: `${lastStart} to ${lastEnd}` };
  }
  const lastDays = /^last\s+(\d{1,3})\s+days?$/.exec(raw);
  if (lastDays) {
    const n = Math.max(1, Math.min(365, Number(lastDays[1])));
    const from = offsetDay(day, -(n - 1));
    return { from, to: day, label: `${from} to ${day}` };
  }
  const nextDays = /^next\s+(\d{1,3})\s+days?$/.exec(raw);
  if (nextDays) {
    const n = Math.max(1, Math.min(365, Number(nextDays[1])));
    const to = offsetDay(day, n - 1);
    return { from: day, to, label: `${day} to ${to}` };
  }
  if (iso(raw)) return { from: raw, to: raw, label: raw };
  return null;
}

const cleanText = (v: unknown, max = 260) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const safeLimit = (fallback: number) =>
  z.coerce.number().finite().transform((n) => Math.max(1, Math.min(MAX_ROWS, Math.trunc(n)))).optional().nullable().catch(fallback);

// ---------- Tool 1: Candidates & Screening ----------
const candidateArgs = z.object({
  search: z.string().trim().max(120).optional().nullable(),
  candidate_id: z.coerce.number().int().positive().optional().nullable(),
  skills: z.string().trim().max(120).optional().nullable(),
  location: z.string().trim().max(100).optional().nullable(),
  talent_pool: z.string().trim().max(100).optional().nullable(),
  screening_status: z.enum(["pending", "submitted", "expired"]).optional().nullable().catch(null),
  min_screening_score: z.coerce.number().transform((n) => Math.max(0, Math.min(100, n))).optional().nullable().catch(null),
  include_notes: z.boolean().optional().nullable(),
  limit: safeLimit(15),
});

async function runCandidatesTool(ctx: ToolExecutionContext, raw: unknown): Promise<ToolResult> {
  const args = candidateArgs.parse(raw ?? {});
  if (!ctx.access.permissions["candidates.view"]) {
    return { tool: "search_candidates_and_screening", summary: "You do not have candidates.view permission.", total: 0, rows: [], truncated: false, sources: [] };
  }
  const all = canSeeAll(ctx.access);
  const userId = ctx.access.user_id;
  const limit = Math.min(args.limit ?? 15, MAX_ROWS);
  const params: unknown[] = [all, userId];
  const where: string[] = [`($1::boolean OR ${candidateAccessPredicate("c", "$2")})`];
  if (args.candidate_id) {
    params.push(args.candidate_id);
    where.push(`c.id = $${params.length}::bigint`);
  }
  if (args.search) {
    params.push(`%${args.search}%`);
    where.push(`(c.full_name ILIKE $${params.length} OR COALESCE(c.skills,'') ILIKE $${params.length} OR COALESCE(to_jsonb(c)->>'job_title','') ILIKE $${params.length} OR COALESCE(c.location,'') ILIKE $${params.length})`);
  }
  if (args.skills) {
    params.push(`%${args.skills}%`);
    where.push(`(COALESCE(c.skills,'') ILIKE $${params.length} OR COALESCE(to_jsonb(c)->>'skillset','') ILIKE $${params.length} OR COALESCE(to_jsonb(c)->>'experience_summary','') ILIKE $${params.length})`);
  }
  if (args.location) {
    params.push(`%${args.location}%`);
    where.push(`COALESCE(c.location,'') ILIKE $${params.length}`);
  }
  if (args.screening_status || args.min_screening_score != null) {
    const scConds: string[] = ["st.candidate_id = c.id"];
    if (args.screening_status) {
      params.push(args.screening_status);
      scConds.push(`st.status = $${params.length}::text`);
    }
    if (args.min_screening_score != null) {
      params.push(args.min_screening_score);
      scConds.push(`st.score >= $${params.length}::numeric`);
    }
    where.push(`EXISTS (SELECT 1 FROM screening_tests st WHERE ${scConds.join(" AND ")})`);
  }
  if (args.talent_pool) {
    params.push(`%${args.talent_pool}%`);
    where.push(`EXISTS (SELECT 1 FROM talent_pool_members tpm JOIN talent_pools tp ON tp.id = tpm.pool_id WHERE tpm.candidate_id = c.id AND tp.name ILIKE $${params.length})`);
  }
  params.push(limit);
  const limitParam = `$${params.length}`;

  const res = await safeQuery(
    ctx.db,
    `SELECT c.id, c.full_name, c.location, c.skills,
            to_jsonb(c)->>'job_title' AS job_title,
            to_jsonb(c)->>'notice_period' AS notice_period,
            to_jsonb(c)->>'experience_summary' AS experience_summary,
            COUNT(*) OVER()::int AS total
     FROM candidates c
     WHERE ${where.join(" AND ")}
     ORDER BY c.updated_at DESC, c.id DESC
     LIMIT ${limitParam}`,
    params
  );

  const ids = res.rows.map((r) => Number(r.id)).filter(Number.isFinite);
  const appsByCand = new Map<number, Record<string, unknown>[]>();
  const screenByCand = new Map<number, Record<string, unknown>[]>();
  const matchByCand = new Map<number, Record<string, unknown>[]>();
  const poolsByCand = new Map<number, string[]>();
  const notesByCand = new Map<number, string[]>();
  const sheetByName = new Map<string, Record<string, unknown>[]>();

  if (ids.length) {
    const apps = await safeQuery(
      ctx.db,
      `SELECT a.id, a.candidate_id, a.job_id, COALESCE(a.stage, a.status) AS stage,
              j.title AS role, j.company AS client, u.full_name AS recruiter,
              CASE WHEN a.interview_scheduled THEN a.interview_datetime END AS interview_datetime,
              to_jsonb(a)->>'interview_round_status' AS interview_round_status
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN users u ON u.id = a.assigned_recruiter_user_id
       WHERE a.candidate_id = ANY($1::bigint[])
         AND ${atsPredicate("a", "$2", "$3")}
       ORDER BY a.updated_at DESC, a.id DESC`,
      [ids, all, userId]
    );
    for (const row of apps.rows) {
      const k = Number(row.candidate_id);
      const list = appsByCand.get(k) ?? [];
      if (list.length < 5) list.push({ application_id: Number(row.id), role: row.role, client: row.client, stage: row.stage, recruiter: row.recruiter || "Unassigned", interview_datetime: row.interview_datetime, interview_round_status: row.interview_round_status });
      appsByCand.set(k, list);
    }

    const screen = await safeQuery(
      ctx.db,
      `SELECT st.candidate_id, st.application_id, st.status, st.score, st.quality_flag,
              LEFT(COALESCE(st.feedback,''), 220) AS feedback,
              LEFT(COALESCE(st.strengths,''), 180) AS strengths,
              LEFT(COALESCE(st.weaknesses,''), 180) AS weaknesses,
              st.expires_at, st.submitted_at
       FROM screening_tests st
       JOIN applications a ON a.id = st.application_id
       WHERE st.candidate_id = ANY($1::bigint[])
         AND ${atsPredicate("a", "$4", "$5")}
         AND ($2::text IS NULL OR st.status = $2)
         AND ($3::numeric IS NULL OR st.score >= $3)
       ORDER BY st.created_at DESC, st.id DESC`,
      [ids, args.screening_status ?? null, args.min_screening_score ?? null, all, userId]
    );
    for (const row of screen.rows) {
      const k = Number(row.candidate_id);
      const list = screenByCand.get(k) ?? [];
      const redact = (v: unknown) =>
        String(v || "")
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
          .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, "[redacted-phone]")
          .replace(/https?:\/\/\S+/gi, "[redacted-url]");
      if (list.length < 3) {
        list.push({
          status: row.status,
          score: row.score,
          quality_flag: row.quality_flag,
          feedback: redact(row.feedback),
          strengths: redact(row.strengths),
          weaknesses: redact(row.weaknesses),
          submitted_at: row.submitted_at,
          expires_at: row.expires_at,
        });
      }
      screenByCand.set(k, list);
    }

    const matches = await safeQuery(
      ctx.db,
      `SELECT candidate_id, job_id, match_score
       FROM single_candidate_match_checks
       WHERE candidate_id = ANY($1::bigint[]) AND ($2::boolean OR created_by_user_id = $3::bigint)
       ORDER BY id DESC LIMIT 50`,
      [ids, all, userId]
    );
    for (const row of matches.rows) {
      const k = Number(row.candidate_id);
      const list = matchByCand.get(k) ?? [];
      if (list.length < 3) list.push({ job_id: Number(row.job_id), match_score: row.match_score });
      matchByCand.set(k, list);
    }

    const pools = await safeQuery(
      ctx.db,
      `SELECT tpm.candidate_id, tp.name
       FROM talent_pool_members tpm JOIN talent_pools tp ON tp.id = tpm.pool_id
       WHERE tpm.candidate_id = ANY($1::bigint[])`,
      [ids]
    );
    for (const row of pools.rows) {
      const k = Number(row.candidate_id);
      const list = poolsByCand.get(k) ?? [];
      list.push(String(row.name));
      poolsByCand.set(k, list);
    }

    if (args.include_notes && ctx.surface === "private") {
      // Never send raw candidate notes (may contain PII) to OpenAI; expose count only.
      const notes = await safeQuery(
        ctx.db,
        `SELECT candidate_id, COUNT(*)::int AS note_count
         FROM candidate_notes
         WHERE candidate_id = ANY($1::bigint[])
         GROUP BY candidate_id`,
        [ids]
      );
      for (const row of notes.rows) {
        const k = Number(row.candidate_id);
        const count = Number(row.note_count ?? 0);
        if (count > 0) {
          notesByCand.set(k, [`${count} internal note(s) recorded — open candidate profile to read.`]);
        }
      }
    }
  }

  // Also check fresh Sheet submissions for matching candidate name (notice period / feedback / offer status)
  const src = await safeQuery(ctx.db, "SELECT last_success_at, interval_minutes FROM recruitment_sheet_source WHERE id=1");
  const sheetFresh = !src.missing && !freshness(src.rows[0] as never, ctx.askedAt).stale;
  if (sheetFresh && args.search) {
    const sh = await safeQuery(
      ctx.db,
      `SELECT candidate, source_no, client, role, status, notice_days, next_action, LEFT(COALESCE(feedback,''), 200) AS feedback, submitted_on::text
       FROM recruitment_sheet_submissions
       WHERE missing_since IS NULL AND lower(candidate) LIKE lower($1)
         AND ($2::boolean OR recruiter_user_id = $3::bigint)
       ORDER BY submitted_on DESC, id DESC LIMIT 10`,
      [`%${args.search}%`, all, userId]
    );
    for (const row of sh.rows) {
      const k = String(row.candidate).toLowerCase();
      const list = sheetByName.get(k) ?? [];
      list.push(row);
      sheetByName.set(k, list);
    }
  }

  const rows = res.rows.map((r) => {
    const cid = Number(r.id);
    const out: Record<string, unknown> = {
      candidate_id: cid,
      name: cleanText(r.full_name, 100),
      location: cleanText(r.location, 80) || null,
      job_title: cleanText(r.job_title, 100) || null,
      skills: cleanText(r.skills, 180) || null,
      notice_period: r.notice_period ?? null,
      applications: appsByCand.get(cid) ?? [],
      screening_tests: screenByCand.get(cid) ?? [],
    };
    const m = matchByCand.get(cid);
    if (m?.length) out.jd_matches = m;
    const p = poolsByCand.get(cid);
    if (p?.length) out.talent_pools = p;
    const n = notesByCand.get(cid);
    if (n?.length) out.recent_notes = n;
    const sh = sheetByName.get(String(r.full_name).toLowerCase());
    if (sh?.length) out.sheet_records = sh;
    return out;
  });

  const total = Number(res.rows[0]?.total ?? rows.length);
  const sources: ToolSource[] = [{ label: "Candidates", href: "/candidates" }];
  if (rows.some((r) => Array.isArray(r.screening_tests) && r.screening_tests.length > 0)) {
    sources.push({ label: "Screening", href: "/screening" });
  }
  if (rows.length === 1 && ctx.surface === "private") {
    sources.push({ label: `Open ${rows[0].name}`, href: `/candidates/${rows[0].candidate_id}` });
  }

  return {
    tool: "search_candidates_and_screening",
    summary: `Found ${total} matching candidate${total === 1 ? "" : "s"} (showing ${rows.length}).`,
    total,
    rows,
    truncated: total > rows.length,
    sources,
    entityRefs: { candidate_ids: rows.map((r) => r.candidate_id).slice(0, 10) },
  };
}

// ---------- Tool 2: Jobs, Requisitions & Clients ----------
const jobsClientsArgs = z.object({
  view: z.enum(["jobs", "requisitions", "clients"]).default("jobs"),
  search: z.string().trim().max(120).optional().nullable(),
  status: z.string().trim().max(40).optional().nullable(),
  location: z.string().trim().max(100).optional().nullable(),
  without_stage: z.enum(["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"]).optional().nullable(),
  with_interviews_period: z.string().trim().max(40).optional().nullable(),
  include_renewals: z.boolean().optional().nullable(),
  limit: safeLimit(15),
});

async function runJobsClientsTool(ctx: ToolExecutionContext, raw: unknown): Promise<ToolResult> {
  const args = jobsClientsArgs.parse(raw ?? {});
  if (!ctx.access.permissions["jobs.view"]) {
    return { tool: "query_jobs_requisitions_clients", summary: "You do not have jobs.view permission.", total: 0, rows: [], truncated: false, sources: [] };
  }
  const all = canSeeAll(ctx.access);
  const userId = ctx.access.user_id;
  const limit = Math.min(args.limit ?? 15, MAX_ROWS);

  if (args.view === "clients") {
    const vendorRes = await safeQuery(
      ctx.db,
      `SELECT v.id, v.name, v.email, v.phone, v.website_url,
              v.agreement_start_date::text, v.agreement_end_date::text, v.renewal_notice_days,
              (SELECT COUNT(*)::int FROM jobs j WHERE (j.vendor_id = v.id OR lower(trim(j.company)) = lower(trim(v.name))) AND lower(j.status) = 'open') AS open_jobs,
              (SELECT COUNT(*)::int FROM jobs j WHERE (j.vendor_id = v.id OR lower(trim(j.company)) = lower(trim(v.name)))) AS total_jobs
       FROM vendors v
       WHERE ($1::boolean OR v.created_by_user_id = $2::bigint
              OR EXISTS (SELECT 1 FROM jobs j WHERE (j.vendor_id = v.id OR lower(trim(j.company)) = lower(trim(v.name))) AND ${jobAccessPredicate("j", "$2")}))
         AND ($3::text IS NULL OR v.name ILIKE $3 OR COALESCE(v.notes,'') ILIKE $3)
       ORDER BY open_jobs DESC, v.name ASC`,
      [all, userId, args.search ? `%${args.search}%` : null]
    );
    const jobClientsRes = await safeQuery(
      ctx.db,
      `SELECT COALESCE(NULLIF(trim(j.company), ''), 'Unspecified') AS name,
              COUNT(*) FILTER (WHERE lower(j.status) = 'open')::int AS open_jobs,
              COUNT(*)::int AS total_jobs
       FROM jobs j
       WHERE ($1::boolean OR ${jobAccessPredicate("j", "$2")})
         AND ($3::text IS NULL OR j.company ILIKE $3)
       GROUP BY 1
       ORDER BY open_jobs DESC, name ASC`,
      [all, userId, args.search ? `%${args.search}%` : null]
    );
    const clientIds = vendorRes.rows.map((r) => Number(r.id));
    const spocs = new Map<number, Record<string, unknown>[]>();
    const renewals = new Map<number, string>();
    if (clientIds.length) {
      const sp = await safeQuery(
        ctx.db,
        `SELECT client_id, name, designation FROM client_contacts WHERE client_id = ANY($1::bigint[]) ORDER BY id DESC`,
        [clientIds]
      );
      for (const s of sp.rows) {
        const k = Number(s.client_id);
        const list = spocs.get(k) ?? [];
        // Zero-PII-to-OpenAI: never include SPOC email/phone in LLM tool results.
        if (list.length < 3) list.push({ name: s.name, designation: s.designation });
        spocs.set(k, list);
      }
      if (args.include_renewals) {
        const al = await safeQuery(
          ctx.db,
          `SELECT client_id, message FROM client_renewal_alerts WHERE client_id = ANY($1::bigint[]) ORDER BY created_at DESC`,
          [clientIds]
        );
        for (const a of al.rows) {
          if (!renewals.has(Number(a.client_id))) renewals.set(Number(a.client_id), cleanText(a.message, 160));
        }
      }
    }
    const merged = new Map<string, Record<string, unknown>>();
    for (const r of vendorRes.rows) {
      const key = String(r.name ?? "").trim().toLowerCase();
      if (!key) continue;
      merged.set(key, {
        client_id: Number(r.id),
        name: r.name,
        open_jobs: Number(r.open_jobs ?? 0),
        total_jobs: Number(r.total_jobs ?? 0),
        agreement_end_date: r.agreement_end_date ?? null,
        spocs: spocs.get(Number(r.id)) ?? [],
        ...(renewals.has(Number(r.id)) ? { renewal_alert: renewals.get(Number(r.id)) } : {}),
      });
    }
    for (const j of jobClientsRes.rows) {
      const key = String(j.name ?? "").trim().toLowerCase();
      if (!key || merged.has(key)) continue;
      merged.set(key, {
        client_id: null,
        name: j.name,
        open_jobs: Number(j.open_jobs ?? 0),
        total_jobs: Number(j.total_jobs ?? 0),
        agreement_end_date: null,
        spocs: [],
        source: "jobs.company",
      });
    }
    const allClients = [...merged.values()].sort(
      (a, b) => Number(b.open_jobs ?? 0) - Number(a.open_jobs ?? 0) || String(a.name).localeCompare(String(b.name))
    );
    const sliced = allClients.slice(0, limit);
    return {
      tool: "query_jobs_requisitions_clients",
      summary: `Found ${allClients.length} client${allClients.length === 1 ? "" : "s"} (${allClients.filter(c => Number(c.open_jobs) > 0).length} with open roles; showing ${sliced.length}).`,
      total: allClients.length,
      rows: sliced,
      truncated: allClients.length > sliced.length,
      sources: [{ label: "Clients", href: "/clients" }, { label: "Jobs", href: "/jobs" }],
      entityRefs: { client_ids: clientIds.slice(0, 10) },
    };
  }

  if (args.view === "requisitions") {
    if (!ctx.access.permissions["approvals.manage"] && !all) {
      return { tool: "query_jobs_requisitions_clients", summary: "You do not have approvals.manage permission to view all requisitions.", total: 0, rows: [], truncated: false, sources: [{ label: "Jobs", href: "/jobs?view=requisition" }] };
    }
    const res = await safeQuery(
      ctx.db,
      `SELECT ar.id, ar.job_id, j.title, j.company, ar.status, ar.notes, ar.decided_at, ar.created_at,
              req.full_name AS requester, app.full_name AS approver, COUNT(*) OVER()::int AS total
       FROM approval_requests ar
       JOIN jobs j ON j.id = ar.job_id
       LEFT JOIN users req ON req.id = ar.requester_id
       LEFT JOIN users app ON app.id = ar.approver_id
       WHERE ($1::boolean OR ar.requester_id = $2::bigint OR ar.approver_id = $2::bigint OR ${jobAccessPredicate("j", "$2")})
         AND ($3::text IS NULL OR lower(ar.status) = lower($3))
         AND ($4::text IS NULL OR j.title ILIKE $4 OR j.company ILIKE $4)
       ORDER BY ar.created_at DESC, ar.id DESC
       LIMIT $5`,
      [all, userId, args.status ?? null, args.search ? `%${args.search}%` : null, limit]
    );
    const total = Number(res.rows[0]?.total ?? 0);
    return {
      tool: "query_jobs_requisitions_clients",
      summary: `Found ${total} requisition approval request${total === 1 ? "" : "s"} (showing ${res.rows.length}).`,
      total,
      rows: res.rows.map((r) => ({
        request_id: Number(r.id),
        job_id: Number(r.job_id),
        title: r.title,
        company: r.company,
        status: r.status,
        requester: r.requester ?? "Unknown",
        approver: r.approver ?? "Pending assignment",
        notes: cleanText(r.notes, 160) || null,
        decided_at: r.decided_at ?? null,
        created_at: r.created_at,
      })),
      truncated: total > res.rows.length,
      sources: [{ label: "Requisitions", href: "/jobs?view=requisition" }],
    };
  }

  // Default: jobs
  const range = args.with_interviews_period ? resolveIstDateRange(args.with_interviews_period, null, null, ctx.askedAt) : null;
  const params: unknown[] = [all, userId, args.search ? `%${args.search}%` : null, args.status ?? null, args.location ? `%${args.location}%` : null, args.without_stage ?? null, range?.from ?? null, range?.to ?? null, limit];
  const res = await safeQuery(
    ctx.db,
    `SELECT j.id, j.title, j.company, j.location, j.status,
            owner.full_name AS owner_name,
            to_jsonb(j)->>'employment_type' AS employment_type,
            to_jsonb(j)->>'experience_requirement' AS experience_requirement,
            (to_jsonb(j)->>'open_positions')::int AS open_positions,
            (SELECT COUNT(*)::int FROM applications a WHERE a.job_id = j.id) AS total_applications,
            (SELECT COUNT(*)::int FROM applications a WHERE a.job_id = j.id AND COALESCE(a.stage, a.status) = 'Selected') AS selected_count,
            (SELECT COUNT(*)::int FROM applications a WHERE a.job_id = j.id AND COALESCE(a.stage, a.status) = 'Interview') AS interview_count,
            COUNT(*) OVER()::int AS total
     FROM jobs j
     LEFT JOIN users owner ON owner.id = j.created_by_user_id
     WHERE ($1::boolean OR ${jobAccessPredicate("j", "$2")})
       AND ($3::text IS NULL OR j.title ILIKE $3 OR j.company ILIKE $3)
       AND ($4::text IS NULL OR lower(j.status) = lower($4))
       AND ($5::text IS NULL OR j.location ILIKE $5)
       AND ($6::text IS NULL OR NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id AND COALESCE(a.stage, a.status) = $6))
       AND ($7::date IS NULL OR EXISTS (
         SELECT 1 FROM applications a WHERE a.job_id = j.id AND a.stage = 'Interview' AND a.interview_scheduled
           AND COALESCE(a.interview_substatus,'') IN ('','scheduled')
           AND a.interview_datetime >= ($7::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND a.interview_datetime < (($8::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
       ))
     ORDER BY j.updated_at DESC, j.id DESC
     LIMIT $9`,
    params
  );

  const jobIds = res.rows.map((r) => Number(r.id));
  const riskByJob = new Map<number, Record<string, unknown>>();
  const recruitersByJob = new Map<number, string[]>();
  const teamByJob = new Map<number, string[]>();
  if (jobIds.length) {
    const [risks, recs, team] = await Promise.all([
      safeQuery(
        ctx.db,
        `SELECT job_id, risk_type, risk_score, confidence_band FROM job_risk_insights WHERE job_id = ANY($1::bigint[]) ORDER BY risk_score DESC`,
        [jobIds]
      ),
      safeQuery(
        ctx.db,
        `SELECT a.job_id, u.full_name FROM applications a JOIN users u ON u.id = a.assigned_recruiter_user_id
         WHERE a.job_id = ANY($1::bigint[]) GROUP BY a.job_id, u.full_name ORDER BY COUNT(*) DESC`,
        [jobIds]
      ),
      safeQuery(
        ctx.db,
        `SELECT jt.job_id, u.full_name FROM job_team jt JOIN users u ON u.id = jt.user_id WHERE jt.job_id = ANY($1::bigint[])`,
        [jobIds]
      ),
    ]);
    for (const rk of risks.rows) {
      if (!riskByJob.has(Number(rk.job_id))) riskByJob.set(Number(rk.job_id), { risk_type: rk.risk_type, risk_score: rk.risk_score, confidence_band: rk.confidence_band });
    }
    for (const rc of recs.rows) {
      const k = Number(rc.job_id);
      const list = recruitersByJob.get(k) ?? [];
      if (list.length < 4) list.push(String(rc.full_name));
      recruitersByJob.set(k, list);
    }
    for (const tm of team.rows) {
      const k = Number(tm.job_id);
      const list = teamByJob.get(k) ?? [];
      if (list.length < 4) list.push(String(tm.full_name));
      teamByJob.set(k, list);
    }
  }

  const total = Number(res.rows[0]?.total ?? 0);
  return {
    tool: "query_jobs_requisitions_clients",
    summary: `Found ${total} matching job${total === 1 ? "" : "s"} (showing ${res.rows.length}).`,
    total,
    rows: res.rows.map((r) => ({
      job_id: Number(r.id),
      title: r.title,
      company: r.company,
      location: r.location,
      status: r.status,
      owner: r.owner_name ?? "Unassigned",
      team: teamByJob.get(Number(r.id)) ?? [],
      recruiters: recruitersByJob.get(Number(r.id)) ?? [],
      employment_type: r.employment_type ?? null,
      open_positions: r.open_positions ?? null,
      total_applications: Number(r.total_applications ?? 0),
      interview_count: Number(r.interview_count ?? 0),
      selected_count: Number(r.selected_count ?? 0),
      ...(riskByJob.has(Number(r.id)) ? { top_risk: riskByJob.get(Number(r.id)) } : {}),
    })),
    truncated: total > res.rows.length,
    sources: [{ label: "Jobs", href: "/jobs" }],
    entityRefs: { job_ids: jobIds.slice(0, 10) },
  };
}

// ---------- Tool 3: Pipeline & Ownership ----------
const pipelineArgs = z.object({
  mode: z.enum(["summary", "list", "workload", "stale"]).default("summary"),
  stage: z.enum(["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"]).optional().nullable(),
  job_search: z.string().trim().max(120).optional().nullable(),
  recruiter: z.string().trim().max(100).optional().nullable(),
  unassigned_only: z.boolean().optional().nullable(),
  source: z.string().trim().max(80).optional().nullable(),
  stale_days: z.coerce.number().transform((n) => Math.max(1, Math.min(180, Math.trunc(n)))).optional().nullable().catch(null),
  limit: safeLimit(15),
});

async function runPipelineTool(ctx: ToolExecutionContext, raw: unknown): Promise<ToolResult> {
  const args = pipelineArgs.parse(raw ?? {});
  if (!ctx.access.permissions["pipeline.view"]) {
    return { tool: "query_pipeline_and_ownership", summary: "You do not have pipeline.view permission.", total: 0, rows: [], truncated: false, sources: [] };
  }
  const all = canSeeAll(ctx.access);
  const userId = ctx.access.user_id;
  const limit = Math.min(args.limit ?? 15, MAX_ROWS);

  const filterParams: unknown[] = [all, userId, args.stage ?? null, args.job_search ? `%${args.job_search}%` : null, args.recruiter ? `%${args.recruiter}%` : null, args.source ? `%${args.source}%` : null];
  const baseWhere = `${atsPredicate("a", "$1", "$2")}
    AND ($3::text IS NULL OR COALESCE(a.stage, a.status) = $3)
    AND ($4::text IS NULL OR j.title ILIKE $4 OR j.company ILIKE $4)
    AND ($5::text IS NULL OR COALESCE(rec.full_name,'') ILIKE $5)
    AND ($6::text IS NULL OR COALESCE(a.source,'') ILIKE $6)
    ${args.unassigned_only ? "AND a.assigned_recruiter_user_id IS NULL" : ""}`;

  if (args.mode === "workload") {
    const res = await safeQuery(
      ctx.db,
      `SELECT COALESCE(rec.full_name, 'Unassigned') AS recruiter,
              COUNT(*)::int AS active_applications,
              COUNT(*) FILTER (WHERE COALESCE(a.stage, a.status) = 'Interview')::int AS interviews,
              COUNT(*) FILTER (WHERE COALESCE(a.stage, a.status) = 'Screening')::int AS screening,
              COUNT(*) OVER()::int AS total
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN users rec ON rec.id = a.assigned_recruiter_user_id
       WHERE COALESCE(a.stage, a.status) NOT IN ('Rejected', 'Closed', 'Joined', 'Hired', 'Screening Failed', 'Selected')
         AND ${baseWhere}
       GROUP BY rec.id, rec.full_name
       ORDER BY active_applications DESC, recruiter ASC
       LIMIT $${filterParams.length + 1}`,
      [...filterParams, limit]
    );
    const total = Number(res.rows[0]?.total ?? 0);
    return {
      tool: "query_pipeline_and_ownership",
      summary: `Recruiter workload across ${total} owner group${total === 1 ? "" : "s"}.`,
      total,
      rows: res.rows.map(({ total: _t, ...rest }) => rest),
      truncated: total > res.rows.length,
      sources: [{ label: "Pipeline", href: "/pipeline" }, { label: "Analytics", href: "/analytics" }],
    };
  }

  if (args.mode === "stale") {
    const slaRes = await safeQuery<{ stale_in_stage_days: number }>(ctx.db, "SELECT stale_in_stage_days FROM sla_settings WHERE id = 1");
    const threshold = args.stale_days ?? Number(slaRes.rows[0]?.stale_in_stage_days ?? 7);
    const res = await safeQuery(
      ctx.db,
      `SELECT a.id AS application_id, c.full_name AS candidate, j.title AS role, j.company AS client,
              COALESCE(a.stage, a.status) AS stage, COALESCE(rec.full_name, 'Unassigned') AS recruiter,
              GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - a.updated_at)) / 86400))::int AS days_in_stage,
              COUNT(*) OVER()::int AS total
       FROM applications a
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN users rec ON rec.id = a.assigned_recruiter_user_id
       WHERE COALESCE(a.stage, a.status) NOT IN ('Selected', 'Rejected', 'Closed', 'Joined', 'Hired')
         AND a.updated_at < NOW() - ($${filterParams.length + 1}::int * INTERVAL '1 day')
         AND ${baseWhere}
       ORDER BY a.updated_at ASC
       LIMIT $${filterParams.length + 2}`,
      [...filterParams, threshold, limit]
    );
    const total = Number(res.rows[0]?.total ?? 0);
    return {
      tool: "query_pipeline_and_ownership",
      summary: `Found ${total} stale application${total === 1 ? "" : "s"} unchanged for more than ${threshold} days.`,
      total,
      rows: res.rows.map(({ total: _t, ...rest }) => rest),
      truncated: total > res.rows.length,
      sources: [{ label: "Pipeline", href: "/pipeline" }],
    };
  }

  if (args.mode === "summary") {
    const counts = await safeQuery(
      ctx.db,
      `SELECT COALESCE(a.stage, a.status) AS stage, COUNT(*)::int AS count
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN users rec ON rec.id = a.assigned_recruiter_user_id
       WHERE ${baseWhere}
       GROUP BY COALESCE(a.stage, a.status)
       ORDER BY count DESC`,
      filterParams
    );
    const total = counts.rows.reduce((sum, r) => sum + Number(r.count ?? 0), 0);
    return {
      tool: "query_pipeline_and_ownership",
      summary: `Current pipeline totals ${total} application${total === 1 ? "" : "s"} across ${counts.rows.length} stage${counts.rows.length === 1 ? "" : "s"}.`,
      total,
      rows: counts.rows,
      truncated: false,
      sources: [{ label: "Pipeline", href: "/pipeline" }],
    };
  }

  // list
  const res = await safeQuery(
    ctx.db,
    `SELECT a.id AS application_id, c.id AS candidate_id, c.full_name AS candidate,
            j.id AS job_id, j.title AS role, j.company AS client,
            COALESCE(a.stage, a.status) AS stage, a.source,
            COALESCE(rec.full_name, 'Unassigned') AS recruiter,
            a.updated_at,
            COUNT(*) OVER()::int AS total
     FROM applications a
     JOIN candidates c ON c.id = a.candidate_id
     JOIN jobs j ON j.id = a.job_id
     LEFT JOIN users rec ON rec.id = a.assigned_recruiter_user_id
     WHERE ${baseWhere}
     ORDER BY a.updated_at DESC, a.id DESC
     LIMIT $${filterParams.length + 1}`,
    [...filterParams, limit]
  );
  const total = Number(res.rows[0]?.total ?? 0);
  return {
    tool: "query_pipeline_and_ownership",
    summary: `Found ${total} pipeline application${total === 1 ? "" : "s"} (showing ${res.rows.length}).`,
    total,
    rows: res.rows.map(({ total: _t, ...rest }) => rest),
    truncated: total > res.rows.length,
    sources: [{ label: "Pipeline", href: "/pipeline" }],
    entityRefs: { application_ids: res.rows.map((r) => Number(r.application_id)).slice(0, 10), candidate_ids: res.rows.map((r) => Number(r.candidate_id)).slice(0, 10) },
  };
}

// ---------- Tool 4: Interviews & AI Interviews ----------
const interviewsArgs = z.object({
  mode: z.enum(["ats", "ai_interviews", "both"]).default("both"),
  period: z.string().trim().max(40).optional().nullable(),
  date_from: z.string().trim().max(20).optional().nullable(),
  date_to: z.string().trim().max(20).optional().nullable(),
  status: z.enum(["scheduled", "completed", "cancelled", "no_show", "overdue", "all"]).default("scheduled"),
  job_search: z.string().trim().max(120).optional().nullable(),
  recruiter: z.string().trim().max(100).optional().nullable(),
  candidate: z.string().trim().max(100).optional().nullable(),
  limit: safeLimit(20),
});

async function runInterviewsTool(ctx: ToolExecutionContext, raw: unknown): Promise<ToolResult> {
  const args = interviewsArgs.parse(raw ?? {});
  if (!ctx.access.permissions["interviews.view"] && !ctx.access.permissions["pipeline.view"]) {
    return { tool: "query_interviews", summary: "You do not have interviews.view permission.", total: 0, rows: [], truncated: false, sources: [] };
  }
  const all = canSeeAll(ctx.access);
  const userId = ctx.access.user_id;
  const limit = Math.min(args.limit ?? 20, MAX_ROWS);
  const range = resolveIstDateRange(args.period, args.date_from, args.date_to, ctx.askedAt);
  const rows: Record<string, unknown>[] = [];
  let totalAts = 0;
  let totalAi = 0;
  const sources: ToolSource[] = [{ label: "Interviews", href: range?.from === indiaTime(ctx.askedAt).day && range?.to === range?.from ? "/interviews?preset=today" : "/interviews" }];

  if (args.mode !== "ai_interviews") {
    let statusClause = "a.interview_scheduled = TRUE";
    if (args.status === "scheduled") {
      statusClause = `a.stage = 'Interview' AND a.interview_scheduled = TRUE AND COALESCE(to_jsonb(a)->>'interview_substatus','') IN ('','scheduled')`;
    } else if (args.status === "completed") {
      statusClause = `(COALESCE(to_jsonb(a)->>'interview_substatus','') = 'completed_followup' OR COALESCE(to_jsonb(a)->>'interview_round_status','') = 'completed')`;
    } else if (args.status === "cancelled") {
      statusClause = `COALESCE(to_jsonb(a)->>'interview_substatus','') = 'cancelled'`;
    } else if (args.status === "no_show") {
      statusClause = `(COALESCE((to_jsonb(a)->>'interview_no_show')::boolean, FALSE) = TRUE OR COALESCE(to_jsonb(a)->>'interview_substatus','') = 'no_show')`;
    } else if (args.status === "overdue") {
      statusClause = `a.stage = 'Interview' AND a.interview_scheduled = TRUE AND a.interview_datetime < NOW() AND COALESCE(to_jsonb(a)->>'interview_substatus','') IN ('','scheduled')`;
    }

    const res = await safeQuery(
      ctx.db,
      `SELECT a.id AS application_id, c.full_name AS candidate, j.title AS role, j.company AS client,
              COALESCE(rec.full_name, 'Unassigned') AS recruiter,
              a.interview_datetime,
              COALESCE(NULLIF(to_jsonb(a)->>'interview_substatus',''), NULLIF(to_jsonb(a)->>'interview_round_status',''), 'scheduled') AS interview_status,
              to_jsonb(a)->>'interview_reschedule_reason' AS reschedule_reason,
              to_jsonb(a)->>'interview_cancel_reason' AS cancel_reason,
              COUNT(*) OVER()::int AS total
       FROM applications a
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN users rec ON rec.id = a.assigned_recruiter_user_id
       WHERE ${atsPredicate("a", "$1", "$2")}
         AND ${statusClause}
         AND ($3::date IS NULL OR (a.interview_datetime >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND a.interview_datetime < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')))
         AND ($5::text IS NULL OR j.title ILIKE $5 OR j.company ILIKE $5)
         AND ($6::text IS NULL OR COALESCE(rec.full_name,'') ILIKE $6)
         AND ($7::text IS NULL OR c.full_name ILIKE $7)
       ORDER BY a.interview_datetime ASC NULLS LAST, a.id DESC
       LIMIT $8`,
      [all, userId, range?.from ?? null, range?.to ?? null, args.job_search ? `%${args.job_search}%` : null, args.recruiter ? `%${args.recruiter}%` : null, args.candidate ? `%${args.candidate}%` : null, limit]
    );
    totalAts = Number(res.rows[0]?.total ?? 0);
    for (const r of res.rows) {
      const dt = r.interview_datetime ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(new Date(String(r.interview_datetime))) + " IST" : null;
      rows.push({ kind: "ats_interview", application_id: Number(r.application_id), candidate: r.candidate, role: r.role, client: r.client, recruiter: r.recruiter, when: dt, status: r.interview_status, ...(r.reschedule_reason ? { reschedule_reason: r.reschedule_reason } : {}), ...(r.cancel_reason ? { cancel_reason: r.cancel_reason } : {}) });
    }
  }

  if (args.mode !== "ats") {
    const aiRes = await safeQuery(
      ctx.db,
      `SELECT ai.id, ai.title, ai.status, ai.overall_score, ai.technical_score, ai.communication_score,
              ai.ai_recommendation, ai.recruiter_decision, ai.completed_at, ai.expires_at,
              c.full_name AS candidate, j.title AS role, j.company AS client,
              COUNT(*) OVER()::int AS total
       FROM ai_interviews ai
       JOIN candidates c ON c.id = ai.candidate_id
       JOIN jobs j ON j.id = ai.job_id
       WHERE ($1::boolean OR ai.created_by_user_id = $2::bigint)
         AND ($3::text IS NULL OR j.title ILIKE $3 OR j.company ILIKE $3)
         AND ($4::text IS NULL OR c.full_name ILIKE $4)
         AND ($5::date IS NULL OR (ai.created_at >= ($5::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND ai.created_at < (($6::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')))
       ORDER BY ai.created_at DESC
       LIMIT $7`,
      [all, userId, args.job_search ? `%${args.job_search}%` : null, args.candidate ? `%${args.candidate}%` : null, range?.from ?? null, range?.to ?? null, limit]
    );
    if (!aiRes.missing && aiRes.rows.length > 0) {
      totalAi = Number(aiRes.rows[0]?.total ?? 0);
      sources.push({ label: "AI Interviews", href: "/ai-interviews" });
      for (const r of aiRes.rows) {
        rows.push({ kind: "ai_interview", id: Number(r.id), candidate: r.candidate, role: r.role, client: r.client, status: r.status, overall_score: r.overall_score, recommendation: r.ai_recommendation, recruiter_decision: r.recruiter_decision });
      }
    }
  }

  const label = range ? `${range.label} (IST)` : "all recorded dates";
  return {
    tool: "query_interviews",
    summary: `Found ${totalAts} ATS interview${totalAts === 1 ? "" : "s"} (${args.status}) and ${totalAi} AI interview${totalAi === 1 ? "" : "s"} for ${label}.`,
    total: totalAts + totalAi,
    rows: rows.slice(0, limit),
    truncated: totalAts + totalAi > Math.min(rows.length, limit),
    sources,
  };
}

// ---------- Tool 5: Offers, Joining & Analytics ----------
const offersAnalyticsArgs = z.object({
  mode: z.enum(["offers_joining", "funnel", "rejections", "sources", "trends"]).default("offers_joining"),
  period: z.string().trim().max(40).optional().nullable(),
  date_from: z.string().trim().max(20).optional().nullable(),
  date_to: z.string().trim().max(20).optional().nullable(),
  job_search: z.string().trim().max(120).optional().nullable(),
  limit: safeLimit(15),
});

async function runOffersAnalyticsTool(ctx: ToolExecutionContext, raw: unknown): Promise<ToolResult> {
  const args = offersAnalyticsArgs.parse(raw ?? {});
  if (!ctx.access.permissions["pipeline.view"] && !ctx.access.permissions["jobs.view"]) {
    return { tool: "query_offers_joining_and_analytics", summary: "You do not have permission to view offers or analytics.", total: 0, rows: [], truncated: false, sources: [] };
  }
  const all = canSeeAll(ctx.access);
  const userId = ctx.access.user_id;
  const limit = Math.min(args.limit ?? 15, MAX_ROWS);
  const range = resolveIstDateRange(args.period, args.date_from, args.date_to, ctx.askedAt);

  if (args.mode === "funnel") {
    const res = await safeQuery(
      ctx.db,
      `SELECT COALESCE(a.stage, a.status) AS stage, COUNT(*)::int AS count
       FROM applications a JOIN jobs j ON j.id = a.job_id
       WHERE ${atsPredicate("a", "$1", "$2")}
         AND ($3::date IS NULL OR (a.created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND a.created_at < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')))
         AND ($5::text IS NULL OR j.title ILIKE $5 OR j.company ILIKE $5)
       GROUP BY COALESCE(a.stage, a.status) ORDER BY count DESC`,
      [all, userId, range?.from ?? null, range?.to ?? null, args.job_search ? `%${args.job_search}%` : null]
    );
    const total = res.rows.reduce((s, r) => s + Number(r.count ?? 0), 0);
    return { tool: "query_offers_joining_and_analytics", summary: `Conversion funnel covers ${total} applications${range ? ` (${range.label} IST)` : ""}.`, total, rows: res.rows, truncated: false, sources: [{ label: "Analytics", href: "/analytics" }] };
  }

  if (args.mode === "rejections") {
    const res = await safeQuery(
      ctx.db,
      `SELECT dr.label AS reason, dr.category, COUNT(*)::int AS count
       FROM disposition_events de
       JOIN disposition_reasons dr ON dr.id = de.disposition_reason_id
       JOIN applications a ON de.entity_type = 'application' AND a.id = de.entity_id
       WHERE ${atsPredicate("a", "$1", "$2")}
         AND ($3::date IS NULL OR (de.created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND de.created_at < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')))
       GROUP BY dr.label, dr.category ORDER BY count DESC LIMIT $5`,
      [all, userId, range?.from ?? null, range?.to ?? null, limit]
    );
    const total = res.rows.reduce((s, r) => s + Number(r.count ?? 0), 0);
    return { tool: "query_offers_joining_and_analytics", summary: `${total} structured rejection/withdrawal disposition events recorded.`, total, rows: res.rows, truncated: false, sources: [{ label: "Analytics", href: "/analytics" }] };
  }

  if (args.mode === "sources") {
    const res = await safeQuery(
      ctx.db,
      `SELECT COALESCE(NULLIF(trim(a.source), ''), 'Unspecified') AS source, COUNT(*)::int AS count,
              COUNT(*) FILTER (WHERE COALESCE(a.stage, a.status) = 'Selected')::int AS selected_count
       FROM applications a JOIN jobs j ON j.id = a.job_id
       WHERE ${atsPredicate("a", "$1", "$2")}
         AND ($3::date IS NULL OR (a.created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND a.created_at < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')))
       GROUP BY 1 ORDER BY count DESC LIMIT $5`,
      [all, userId, range?.from ?? null, range?.to ?? null, limit]
    );
    const total = res.rows.reduce((s, r) => s + Number(r.count ?? 0), 0);
    return { tool: "query_offers_joining_and_analytics", summary: `Source breakdown across ${total} applications.`, total, rows: res.rows, truncated: false, sources: [{ label: "Analytics", href: "/analytics" }] };
  }

  if (args.mode === "trends") {
    const res = await safeQuery(
      ctx.db,
      `SELECT date_trunc('week', a.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS week_start,
              COUNT(*)::int AS applications,
              COUNT(*) FILTER (WHERE COALESCE(a.stage, a.status) = 'Selected')::int AS selected
       FROM applications a JOIN jobs j ON j.id = a.job_id
       WHERE ${atsPredicate("a", "$1", "$2")}
         AND a.created_at >= NOW() - INTERVAL '8 weeks'
       GROUP BY 1 ORDER BY 1 DESC LIMIT 8`,
      [all, userId]
    );
    return { tool: "query_offers_joining_and_analytics", summary: `Weekly application trend across the last ${res.rows.length} week(s).`, total: res.rows.length, rows: res.rows, truncated: false, sources: [{ label: "Analytics", href: "/analytics" }] };
  }

  // offers_joining: combine ATS Selected + onboarding packets + placement fees + Sheet outcomes (never refuse if Sheet is absent!)
  const selected = await safeQuery(
    ctx.db,
    `SELECT a.id AS application_id, c.full_name AS candidate, j.title AS role, j.company AS client,
            COALESCE(rec.full_name, 'Unassigned') AS recruiter,
            a.updated_at,
            pkt.status AS onboarding_status, pkt.deadline_at, pkt.submitted_at,
            COUNT(*) OVER()::int AS total
     FROM applications a
     JOIN candidates c ON c.id = a.candidate_id
     JOIN jobs j ON j.id = a.job_id
     LEFT JOIN users rec ON rec.id = a.assigned_recruiter_user_id
     LEFT JOIN LATERAL (
       SELECT status, deadline_at, submitted_at FROM application_onboarding_packets p
       WHERE p.application_id = a.id ORDER BY p.created_at DESC, p.id DESC LIMIT 1
     ) pkt ON TRUE
     WHERE COALESCE(a.stage, a.status) IN ('Selected', 'Hired', 'Joined')
       AND ${atsPredicate("a", "$1", "$2")}
       AND ($3::text IS NULL OR j.title ILIKE $3 OR j.company ILIKE $3)
     ORDER BY a.updated_at DESC
     LIMIT $4`,
    [all, userId, args.job_search ? `%${args.job_search}%` : null, limit]
  );

  // If onboarding_packets table doesn't exist in a minimal fixture, retry selected without it
  const selectedRows = selected.missing
    ? (await safeQuery(
        ctx.db,
        `SELECT a.id AS application_id, c.full_name AS candidate, j.title AS role, j.company AS client,
                COALESCE(rec.full_name, 'Unassigned') AS recruiter, a.updated_at, COUNT(*) OVER()::int AS total
         FROM applications a JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id
         LEFT JOIN users rec ON rec.id = a.assigned_recruiter_user_id
         WHERE COALESCE(a.stage, a.status) IN ('Selected', 'Hired', 'Joined')
           AND ${atsPredicate("a", "$1", "$2")}
           AND ($3::text IS NULL OR j.title ILIKE $3 OR j.company ILIKE $3)
         ORDER BY a.updated_at DESC LIMIT $4`,
        [all, userId, args.job_search ? `%${args.job_search}%` : null, limit]
      )).rows
    : selected.rows;

  const src = await safeQuery(ctx.db, "SELECT last_success_at, interval_minutes, worksheet FROM recruitment_sheet_source WHERE id=1");
  const sheetState = !src.missing ? freshness(src.rows[0] as never, ctx.askedAt) : { stale: true, lastSuccessAt: null };
  let sheetOutcomes: Record<string, unknown>[] = [];
  if (!sheetState.stale) {
    const sh = await safeQuery(
      ctx.db,
      `SELECT candidate, client, role, status, submitted_on::text, next_action
       FROM recruitment_sheet_submissions
       WHERE missing_since IS NULL AND (status LIKE 'OFFER_%' OR status IN ('JOINING_PENDING', 'JOINED', 'SELECTED'))
         AND ($1::boolean OR recruiter_user_id = $2::bigint)
         AND ($3::text IS NULL OR client ILIKE $3 OR role ILIKE $3 OR candidate ILIKE $3)
       ORDER BY submitted_on DESC, id DESC LIMIT $4`,
      [all, userId, args.job_search ? `%${args.job_search}%` : null, limit]
    );
    sheetOutcomes = sh.rows;
  }

  const totalSelected = Number(selectedRows[0]?.total ?? 0);
  const freshnessNote = sheetState.stale
    ? "Google Sheet snapshot is not connected or stale; showing ATS Selected & onboarding records only."
    : `Includes synced Google Sheet offer/joining records (last synced ${new Date(sheetState.lastSuccessAt!).toISOString()}).`;

  return {
    tool: "query_offers_joining_and_analytics",
    summary: `Found ${totalSelected} ATS Selected/Joined record${totalSelected === 1 ? "" : "s"} and ${sheetOutcomes.length} Sheet offer/joining record${sheetOutcomes.length === 1 ? "" : "s"}.`,
    total: totalSelected + sheetOutcomes.length,
    rows: [
      ...selectedRows.map((r) => ({ source: "ats", application_id: Number(r.application_id), candidate: r.candidate, role: r.role, client: r.client, recruiter: r.recruiter, onboarding_status: r.onboarding_status ?? "not_sent" })),
      ...sheetOutcomes.map((r) => ({ source: "sheet", ...r })),
    ],
    truncated: totalSelected > selectedRows.length,
    sources: [{ label: "Selected & Onboarding", href: "/pipeline?stage=Selected" }, { label: "Recruitment Intelligence", href: "/recruitment-intelligence" }],
    freshnessNote,
  };
}

// ---------- Tool 6: Daily Recruiter Activity ----------
const activityArgs = z.object({
  period: z.string().trim().max(40).default("today"),
  date_from: z.string().trim().max(20).optional().nullable(),
  date_to: z.string().trim().max(20).optional().nullable(),
  recruiter: z.string().trim().max(100).optional().nullable(),
});

async function runRecruiterActivityTool(ctx: ToolExecutionContext, raw: unknown): Promise<ToolResult> {
  const args = activityArgs.parse(raw ?? {});
  if (!ctx.access.permissions["jobs.view"] && !ctx.access.permissions["pipeline.view"]) {
    return { tool: "query_recruiter_activity", summary: "You do not have permission to view recruiter activity.", total: 0, rows: [], truncated: false, sources: [] };
  }
  const all = canSeeAll(ctx.access);
  const userId = ctx.access.user_id;
  const range = resolveIstDateRange(args.period, args.date_from, args.date_to, ctx.askedAt) ?? resolveIstDateRange("today", null, null, ctx.askedAt)!;

  const res = await safeQuery(
    ctx.db,
    `WITH bounds AS (
       SELECT ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS ts_from,
              (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS ts_to
     )
     SELECT u.id AS user_id, u.full_name AS recruiter,
       (SELECT COUNT(*)::int FROM candidates c, bounds b WHERE c.created_by_user_id = u.id AND c.created_at >= b.ts_from AND c.created_at < b.ts_to) AS candidates_added,
       (SELECT COUNT(*)::int FROM applications a, bounds b WHERE a.created_by_user_id = u.id AND a.created_at >= b.ts_from AND a.created_at < b.ts_to) AS submissions,
       (SELECT COUNT(*)::int FROM applications a, bounds b WHERE a.assigned_recruiter_user_id = u.id AND a.interview_scheduled = TRUE AND a.interview_datetime >= b.ts_from AND a.interview_datetime < b.ts_to) AS interviews_on_calendar
     FROM users u
     WHERE COALESCE(u.is_active, TRUE) = TRUE
       AND ($3::boolean OR u.id = $4::bigint)
       AND ($5::text IS NULL OR u.full_name ILIKE $5)
     ORDER BY submissions DESC, candidates_added DESC, u.full_name ASC
     LIMIT 25`,
    [range.from, range.to, all, userId, args.recruiter ? `%${args.recruiter}%` : null]
  );

  // Enrich with stage moves from application_stage_history if migration 0126 applied
  const userIds = res.rows.map((r) => Number(r.user_id));
  const moves = new Map<number, number>();
  if (userIds.length) {
    const hist = await safeQuery(
      ctx.db,
      `SELECT changed_by_user_id, COUNT(*)::int AS moves
       FROM application_stage_history
       WHERE changed_by_user_id = ANY($1::bigint[])
         AND created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata')
         AND created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
       GROUP BY changed_by_user_id`,
      [userIds, range.from, range.to]
    );
    for (const h of hist.rows) moves.set(Number(h.changed_by_user_id), Number(h.moves ?? 0));
  }

  const rows = res.rows
    .map((r) => ({
      recruiter: r.recruiter,
      candidates_added: Number(r.candidates_added ?? 0),
      submissions: Number(r.submissions ?? 0),
      stage_moves: moves.get(Number(r.user_id)) ?? 0,
      interviews_on_calendar: Number(r.interviews_on_calendar ?? 0),
    }))
    .filter((r) => all ? (r.candidates_added + r.submissions + r.stage_moves + r.interviews_on_calendar > 0 || args.recruiter) : true);

  return {
    tool: "query_recruiter_activity",
    summary: `Recruiter activity for ${range.label} (IST) across ${rows.length} recruiter${rows.length === 1 ? "" : "s"}.`,
    total: rows.length,
    rows,
    truncated: false,
    sources: [{ label: "Recruiter Activity & Sheet", href: "/recruitment-intelligence" }],
  };
}

// ---------- Tool 7: My Chat Meeting Reminders ----------
async function runMyRemindersTool(ctx: ToolExecutionContext): Promise<ToolResult> {
  const res = await safeQuery(
    ctx.db,
    `SELECT id, title, notes, due_at, status, post_to_chat
     FROM chat_reminders
     WHERE status = 'active'
       AND (user_id = $1::bigint OR (post_to_chat = TRUE AND conversation_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = chat_reminders.conversation_id AND cm.user_id = $1::bigint
       )))
     ORDER BY due_at ASC
     LIMIT 20`,
    [ctx.access.user_id]
  );
  if (res.missing) {
    return { tool: "list_my_reminders", summary: "Reminders table is not available yet.", total: 0, rows: [], truncated: false, sources: [{ label: "Chat Reminders", href: "/chat" }] };
  }
  const rows = res.rows.map((r) => ({
    reminder_id: Number(r.id),
    title: r.title,
    notes: r.notes ?? null,
    when_ist: new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(new Date(String(r.due_at))) + " IST",
    shared_in_chat: Boolean(r.post_to_chat),
  }));
  return {
    tool: "list_my_reminders",
    summary: `Found ${rows.length} upcoming meeting reminder${rows.length === 1 ? "" : "s"}.`,
    total: rows.length,
    rows,
    truncated: false,
    sources: [{ label: "Chat", href: "/chat" }],
  };
}

export const toolDefinitions = [
  {
    type: "function" as const,
    function: {
      name: "search_candidates_and_screening",
      description: "Search ATS candidates (name, skills, location, job title, notice period, talent pools, JD matches, screening test status/scores/feedback) and linked Google Sheet submissions.",
      parameters: {
        type: "object",
        properties: {
          search: { type: "string", description: "Candidate name, email keyword, or job title keyword" },
          candidate_id: { type: "integer", description: "Exact ATS candidate ID" },
          skills: { type: "string", description: "Skill keyword e.g. React, Python, SAP" },
          location: { type: "string" },
          talent_pool: { type: "string" },
          screening_status: { type: "string", enum: ["pending", "submitted", "expired"] },
          min_screening_score: { type: "number" },
          include_notes: { type: "boolean", description: "Include recent candidate notes (private chat only)" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "query_jobs_requisitions_clients",
      description: "Query jobs (status, location, open positions, fill/stage counts, risk insights, jobs missing candidates in a stage, jobs with interviews on a date), requisition approvals (requester/approver/status/notes), or clients/vendors (SPOC contacts, renewal alerts, open jobs).",
      parameters: {
        type: "object",
        properties: {
          view: { type: "string", enum: ["jobs", "requisitions", "clients"] },
          search: { type: "string" },
          status: { type: "string", description: "e.g. open, draft, closed, pending, approved, rejected" },
          location: { type: "string" },
          without_stage: { type: "string", enum: ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] },
          with_interviews_period: { type: "string", description: "e.g. today, tomorrow, yesterday, this week" },
          include_renewals: { type: "boolean" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "query_pipeline_and_ownership",
      description: "Query ATS pipeline stage counts, list applications filtered by stage/job/recruiter/source/unassigned, recruiter workload, or stale/aging applications exceeding SLA days.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["summary", "list", "workload", "stale"] },
          stage: { type: "string", enum: ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] },
          job_search: { type: "string" },
          recruiter: { type: "string" },
          unassigned_only: { type: "boolean" },
          source: { type: "string" },
          stale_days: { type: "integer" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "query_interviews",
      description: "Query ATS scheduled/completed/cancelled/no_show/overdue interviews and AI interviews (scores, recommendations, decisions). Supports today, tomorrow, yesterday, this week, next week, last week, this month, last N days, next N days, or YYYY-MM-DD.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["ats", "ai_interviews", "both"] },
          period: { type: "string" },
          date_from: { type: "string", description: "YYYY-MM-DD" },
          date_to: { type: "string", description: "YYYY-MM-DD" },
          status: { type: "string", enum: ["scheduled", "completed", "cancelled", "no_show", "overdue", "all"] },
          job_search: { type: "string" },
          recruiter: { type: "string" },
          candidate: { type: "string" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "query_offers_joining_and_analytics",
      description: "Query offers, Selected candidates, onboarding packets, synced Google Sheet offer/joining statuses (falls back cleanly to ATS when Sheet isn't connected), conversion funnel, rejection reasons, source effectiveness, and weekly trends.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["offers_joining", "funnel", "rejections", "sources", "trends"] },
          period: { type: "string" },
          date_from: { type: "string" },
          date_to: { type: "string" },
          job_search: { type: "string" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "query_recruiter_activity",
      description: "Query daily or date-range recruiter activity (candidates added, submissions, stage moves, interviews on calendar).",
      parameters: {
        type: "object",
        properties: {
          period: { type: "string", description: "today, yesterday, this week, last week, this month, last 7 days, etc." },
          date_from: { type: "string" },
          date_to: { type: "string" },
          recruiter: { type: "string" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_my_reminders",
      description: "List the current user's upcoming active client meeting reminders saved inside Chat.",
      parameters: { type: "object", properties: {} },
    },
  },
];

export const toolPhaseLabel: Record<string, string> = {
  search_candidates_and_screening: "Checking Candidates & Screening…",
  query_jobs_requisitions_clients: "Checking Jobs, Requisitions & Clients…",
  query_pipeline_and_ownership: "Checking Pipeline & Ownership…",
  query_interviews: "Checking Interviews & AI Interviews…",
  query_offers_joining_and_analytics: "Checking Offers, Joining & Analytics…",
  query_recruiter_activity: "Checking Recruiter Daily Activity…",
  list_my_reminders: "Checking Your Meeting Reminders…",
};

export async function executeAiTool(
  name: string,
  args: unknown,
  ctx: ToolExecutionContext
): Promise<ToolResult> {
  switch (name) {
    case "search_candidates_and_screening":
      return runCandidatesTool(ctx, args);
    case "query_jobs_requisitions_clients":
      return runJobsClientsTool(ctx, args);
    case "query_pipeline_and_ownership":
      return runPipelineTool(ctx, args);
    case "query_interviews":
      return runInterviewsTool(ctx, args);
    case "query_offers_joining_and_analytics":
      return runOffersAnalyticsTool(ctx, args);
    case "query_recruiter_activity":
      return runRecruiterActivityTool(ctx, args);
    case "list_my_reminders":
      return runMyRemindersTool(ctx);
    default:
      return { tool: name, summary: `Unknown tool: ${name}`, total: 0, rows: [], truncated: false, sources: [] };
  }
}

/** Helper used by non-LLM diagnostics / fallback callers. */
export async function defaultReadSource() {
  return readSource({ query });
}
