import { query } from "../db";
import type { AuthAccess } from "../rbac";
import { candidateAccessPredicate } from "../dataScope";
import { identityKey, indiaTime, normalizeEmail, normalizePhone, offsetDay } from "./domain";
import { readSource, type Sql } from "./sync";

export const canManage = (access: AuthAccess) => Boolean(
  access.permissions["candidates.view"] && (
    access.role === "workspace_owner" ||
    (access.role === "admin" && access.access_scope === "all" && access.permissions["analytics.view"])
  )
);
export const canSeeAll = (access: AuthAccess) => Boolean(access.permissions["candidates.view"] &&
  (access.role === "workspace_owner" || (access.role === "admin" || access.role === "hiring_manager" || access.role === "hr")
    && access.access_scope === "all" && access.permissions["analytics.view"]));
export const canUseBot = (access: AuthAccess) => Boolean(access.permissions["candidates.view"] &&
  (canSeeAll(access) || ["recruiter", "hr", "hiring_manager", "coordinator", "admin"].includes(access.role)));

export const periods = ["today", "week", "previous_week", "month", "previous_month"] as const;
export type Period = typeof periods[number];
export const kinds = ["overview", "recruiter", "client", "pending", "interviews", "joining", "rejections"] as const;
export type Kind = typeof kinds[number];

export function dateRange(period: Period, now: Date) {
  const { day, weekday } = indiaTime(now);
  const monthStart = `${day.slice(0, 7)}-01`;
  const previousMonth = `${offsetDay(monthStart, -1).slice(0, 7)}-01`;
  const monday = offsetDay(day, -((weekday + 6) % 7));
  switch (period) {
    case "previous_month": return { from: previousMonth, to: offsetDay(monthStart, -1) };
    case "month": return { from: monthStart, to: day };
    case "previous_week": return { from: offsetDay(monday, -7), to: offsetDay(monday, -1) };
    case "week": return { from: monday, to: day };
    default: return { from: day, to: day };
  }
}

export function freshness(source: Awaited<ReturnType<typeof readSource>>, now: Date) {
  const lastSuccessAt = source?.last_success_at ?? null;
  return { lastSuccessAt, stale: !lastSuccessAt || now.getTime() - new Date(lastSuccessAt).getTime() >
    Math.max(15, (source?.interval_minutes ?? 5) * 3) * 60_000 };
}

type Count = { label: string; count: number };
const pendingStates = ["SUBMITTED", "PENDING_FEEDBACK", "SCREENING", "INTERVIEW_COMPLETED"];
const followupStates = [...pendingStates, "SELECTED", "OFFER_PENDING", "OFFER_RELEASED", "OFFER_ACCEPTED", "JOINING_PENDING"];

export type ReportFilters = { from?: string; to?: string; recruiter?: string; client?: string; role?: string; stage?: string };
const atsPredicate = (alias: string) => `(
  $1::boolean OR ${alias}.created_by_user_id=$2::bigint OR ${alias}.assigned_recruiter_user_id=$2::bigint
  OR EXISTS (SELECT 1 FROM users u JOIN job_team jt ON jt.user_id=u.id WHERE u.id=$2::bigint AND u.access_scope='team' AND jt.job_id=${alias}.job_id)
)`;

export async function report(view: { all: boolean; userId: number | null }, period: Period, now = new Date(), filters: ReportFilters = {}) {
  const preset = dateRange(period, now);
  const bounds = { from: filters.from ?? preset.from, to: filters.to ?? preset.to };
  const source = await readSource();
  const status = freshness(source, now);
  const empty = {
    bounds, ...status, totals: null, recruiters: [] as Count[], clients: [] as Count[], roles: [] as Count[],
    pipeline: [] as Count[], changes: [] as Count[], statusTransitions: null as number | null,
    issueCount: null as number | null, followups: [] as Array<{ source_no: string; client: string; role: string; recruiter: string; status: string; next_action: string; age_days: number; due_date: string | null }>,
    previousWeek: null as number | null,
    overdueHours: source?.overdue_hours ?? 48,
    atsWork: [] as Array<{ id: string; recruiter: string | null; client: string; role: string; stage: string; interview_datetime: string | null }>,
  };
  const atsWork = (await query(`SELECT a.id, u.full_name AS recruiter,j.company AS client,j.title AS role,
    COALESCE(a.stage,a.status) AS stage, CASE WHEN a.interview_scheduled THEN a.interview_datetime END AS interview_datetime
    FROM applications a JOIN jobs j ON j.id=a.job_id LEFT JOIN users u ON u.id=a.assigned_recruiter_user_id
    WHERE ${atsPredicate("a")}
      AND (COALESCE(a.stage,a.status) NOT IN ('Selected','Rejected','Hired','Closed','Joined') OR
        (a.interview_scheduled AND a.interview_datetime>=($3::date::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND a.interview_datetime<(($4::date+2)::timestamp AT TIME ZONE 'Asia/Kolkata')))
      AND ($5::text IS NULL OR strpos(lower(COALESCE(u.full_name,'')),lower($5))>0)
      AND ($6::text IS NULL OR strpos(lower(j.company),lower($6))>0)
      AND ($7::text IS NULL OR strpos(lower(j.title),lower($7))>0)
      AND ($8::text IS NULL OR lower(COALESCE(a.stage,a.status))=lower(replace($8,'_',' ')))
    ORDER BY (a.interview_datetime>=NOW()) DESC NULLS LAST,a.interview_datetime ASC NULLS LAST,a.updated_at DESC LIMIT 100`,
  [view.all, view.userId,bounds.from,bounds.to,filters.recruiter || null,filters.client || null,filters.role || null,filters.stage || null])).rows as typeof empty.atsWork;
  if (!status.lastSuccessAt) return { ...empty, atsWork };
  const params = [view.all, view.userId, bounds.from, bounds.to, pendingStates, now.toISOString(), followupStates,
    filters.recruiter || null, filters.client || null, filters.role || null, filters.stage || null, source?.overdue_hours ?? 48];
  const result = await query(`
    WITH scoped AS (
      SELECT * FROM recruitment_sheet_submissions
      WHERE ($1::boolean OR recruiter_user_id=$2::bigint OR EXISTS (
        SELECT 1 FROM recruitment_submission_links links JOIN applications a ON a.id=links.application_id
        WHERE links.submission_id=recruitment_sheet_submissions.id AND ${atsPredicate("a")}
      ))
      AND ($8::text IS NULL OR strpos(lower(recruiter),lower($8))>0)
      AND ($9::text IS NULL OR strpos(lower(client),lower($9))>0)
      AND ($10::text IS NULL OR strpos(lower(role),lower($10))>0)
      AND ($11::text IS NULL OR lower(status)=lower(replace($11,' ','_')))
    ), cohort AS (
      SELECT * FROM scoped WHERE submitted_on BETWEEN $3::date AND $4::date
    ), current_pipeline AS (
      SELECT * FROM scoped WHERE missing_since IS NULL
    ), changes AS (
      SELECT c.submission_id,c.current_status FROM recruitment_sheet_changes c JOIN scoped s ON s.id=c.submission_id
      WHERE c.previous_status<>c.current_status AND c.detected_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata')
        AND c.detected_at < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata')
        AND c.detected_at <= $6::timestamptz
    )
    SELECT
      (SELECT COUNT(*)::int FROM cohort) AS submissions,
      (SELECT COUNT(*)::int FROM cohort WHERE email_key IS NULL AND phone_key IS NULL) AS identity_missing,
      (SELECT COUNT(DISTINCT COALESCE(
          email_key, (SELECT MIN(peer.email_key) FROM scoped peer WHERE peer.phone_key=cohort.phone_key), phone_key
       ))::int FROM cohort) AS candidates,
      (SELECT COUNT(*)::int FROM current_pipeline WHERE status=ANY($5::text[])) AS pending,
      (SELECT COUNT(*)::int FROM current_pipeline WHERE status=ANY($5::text[]) AND
       GREATEST(submitted_on::timestamp AT TIME ZONE 'Asia/Kolkata',COALESCE((SELECT MAX(c.detected_at)
         FROM recruitment_sheet_changes c WHERE c.submission_id=current_pipeline.id AND c.previous_status<>c.current_status),'-infinity')) < $6::timestamptz-($12::integer * INTERVAL '1 hour')) AS overdue,
      (SELECT COUNT(*)::int FROM cohort WHERE notice_days IS NOT NULL) AS notice_known,
      (SELECT COUNT(*)::int FROM cohort WHERE notice_days BETWEEN 0 AND 15) AS available,
      (SELECT COUNT(*)::int FROM changes) AS transitions,
      (SELECT COALESCE(jsonb_agg(g ORDER BY g.count DESC,g.label),'[]') FROM
        (SELECT recruiter AS label,COUNT(*)::int AS count FROM cohort GROUP BY recruiter) g) AS recruiters,
      (SELECT COALESCE(jsonb_agg(g ORDER BY g.count DESC,g.label),'[]') FROM
        (SELECT client AS label,COUNT(*)::int AS count FROM cohort GROUP BY client) g) AS clients,
      (SELECT COALESCE(jsonb_agg(g ORDER BY g.count DESC,g.label),'[]') FROM
        (SELECT role AS label,COUNT(*)::int AS count FROM cohort GROUP BY role) g) AS roles,
      (SELECT COALESCE(jsonb_agg(g ORDER BY g.count DESC,g.label),'[]') FROM
        (SELECT status AS label,COUNT(*)::int AS count FROM current_pipeline GROUP BY status) g) AS pipeline,
      (SELECT COALESCE(jsonb_agg(g ORDER BY g.count DESC,g.label),'[]') FROM
        (SELECT current_status AS label,COUNT(DISTINCT submission_id)::int AS count FROM changes GROUP BY current_status) g) AS changes,
      (SELECT COALESCE(jsonb_agg(f),'[]') FROM
        (SELECT source_no,client,role,recruiter,status,next_action,
          GREATEST(0,($6::timestamptz AT TIME ZONE 'Asia/Kolkata')::date-submitted_on) AS age_days,
          CASE WHEN status=ANY($5::text[]) THEN ((GREATEST(submitted_on::timestamp,
            COALESCE((SELECT MAX(h.detected_at) AT TIME ZONE 'Asia/Kolkata' FROM recruitment_sheet_changes h
              WHERE h.submission_id=current_pipeline.id AND h.previous_status<>h.current_status),'-infinity'))
            + ($12::integer*INTERVAL '1 hour'))::date)::text END AS due_date
          FROM current_pipeline
           WHERE status=ANY($7::text[]) ORDER BY submitted_on,id LIMIT 100) f) AS followups,
      (SELECT COUNT(*)::int FROM recruitment_sheet_issues i WHERE i.resolved_at IS NULL AND
        ($1::boolean OR EXISTS (SELECT 1 FROM scoped s WHERE s.source_no=i.source_no))) AS issue_count`, params);
  const row = result.rows[0];
  let previousWeek: number | null = null;
  if (!Object.values(filters).some(Boolean) && (period === "week" || period === "previous_week")) {
    const previousTo = offsetDay(bounds.from, -1);
    previousWeek = (await query(`SELECT COUNT(*)::int AS count FROM recruitment_sheet_submissions
      WHERE ($1::boolean OR recruiter_user_id=$2::bigint OR EXISTS (
        SELECT 1 FROM recruitment_submission_links links JOIN applications a ON a.id=links.application_id
        WHERE links.submission_id=recruitment_sheet_submissions.id AND ${atsPredicate("a")}
      )) AND submitted_on BETWEEN $3::date AND $4::date`,
    [view.all, view.userId, offsetDay(previousTo, -6), previousTo])).rows[0].count;
  }
  return {
    ...empty, atsWork,
    totals: { submissions: Number(row.submissions), candidates: row.identity_missing > 0 ? null : Number(row.candidates),
      identifiedCandidates: Number(row.candidates), identityMissing: Number(row.identity_missing),
      pending: Number(row.pending), overdue: Number(row.overdue), available: row.notice_known ? Number(row.available) : null,
      noticeKnown: Number(row.notice_known) },
    recruiters: row.recruiters as Count[], clients: row.clients as Count[], roles: row.roles as Count[],
    pipeline: row.pipeline as Count[], changes: row.changes as Count[], statusTransitions: Number(row.transitions),
    issueCount: Number(row.issue_count), followups: row.followups as typeof empty.followups, previousWeek,
  };
}

export const viewFor = (access: AuthAccess) => ({ all: canSeeAll(access), userId: access.user_id });
export type Report = Awaited<ReturnType<typeof report>>;
export const readable = (value: string) => value.toLowerCase().replace(/_/g, " ").replace(/^\w/, first => first.toUpperCase());

export function interpret(question: string, previous?: { kind: Kind; period: Period; filters?: ReportFilters }) {
  const text = question.toLowerCase();
  const explicit = /\b(last month|previous month)\b/.test(text) ? "previous_month" as const
    : /\b(last week|previous week)\b/.test(text) ? "previous_week" as const
    : /\b(monthly|this month|month to date)\b/.test(text) ? "month" as const
    : /\b(weekly|this week|week to date)\b/.test(text) ? "week" as const
    : /\b(today|daily|morning|eod|current)\b/.test(text) ? "today" as const : null;
  const kind = /\b(pending|follow.?ups?|feedback|overdue)\b/.test(text) ? "pending" as const
    : /\b(interviews?|l1|l2)\b/.test(text) ? "interviews" as const
    : /\b(joining|joined|offers?|selected)\b/.test(text) ? "joining" as const
    : /\b(reject\w*|declined)\b/.test(text) ? "rejections" as const
    : /\b(clients?|customer)\b/.test(text) ? "client" as const
    : /\b(recruiters?|performance|workload)\b/.test(text) ? "recruiter" as const
    : /\b(report|update|submissions?|pipeline|summary|status|how many|weekly|monthly)\b/.test(text) ? "overview" as const : null;
  const filters: ReportFilters = !kind && explicit ? { ...previous?.filters } : {};
  for (const key of ["recruiter", "client", "role"] as const) {
    const value = new RegExp(`\\b${key}\\s*[:=]\\s*(?:"([^"]{1,100})"|([^,;]{1,100}))`, "i").exec(question);
    if (value) filters[key] = (value[1] || value[2]).trim();
  }
  return { period: explicit ?? previous?.period ?? "today", kind: kind ?? (explicit ? previous?.kind ?? "overview" : null), filters };
}

export async function searchCandidate(access: AuthAccess, input: string, {
  exactName = false, db = { query },
}: { exactName?: boolean; db?: Sql } = {}) {
  const term = input.trim();
  const email = normalizeEmail(term);
  const phone = /^[+\d ()-]+$/.test(term) ? normalizePhone(term) : "";
  const phoneLookup = phone.length >= 8 && phone.length <= 15;
  const atsId = /^ATS[ #:-]*(\d{1,14})$/i.exec(term)?.[1] ?? null;
  const sheetId = /^Sheet\s*#\s*(.{1,100})$/i.exec(term)?.[1] ?? null;
  const name = !email && !phoneLookup && !atsId && !sheetId ? term : null;
  const sheetMatch = `(
    ($3::text IS NOT NULL AND email_key=$3) OR ($4::text IS NOT NULL AND phone_key=$4)
    OR ($5::text IS NOT NULL AND ${exactName ? "lower(regexp_replace(trim(candidate),'[[:space:]]+',' ','g'))=lower($5)" : "strpos(lower(candidate),lower($5))>0"})
    OR ($6::text IS NOT NULL AND source_no=$6)
    OR ($7::bigint IS NOT NULL AND linked_application.candidate_id=$7)
  )`;
  const sheet = await db.query(`SELECT s.id,s.source_no,s.candidate,s.client,s.role,s.submitted_on::text,s.feedback,s.status,
    s.notice_days,s.next_action,s.missing_since,last_status,
    CASE WHEN ${atsPredicate("linked_application")} THEN link.application_id END AS linked_application_id
    FROM recruitment_sheet_submissions s
    LEFT JOIN recruitment_submission_links link ON link.submission_id=s.id
    LEFT JOIN applications linked_application ON linked_application.id=link.application_id
    LEFT JOIN LATERAL (SELECT jsonb_agg(h) AS last_status FROM (
      SELECT detected_at,previous_status,current_status,previous_feedback,current_feedback FROM recruitment_sheet_changes
      WHERE submission_id=s.id ORDER BY id DESC LIMIT 15) h) hist ON TRUE
    WHERE ($1::boolean OR recruiter_user_id=$2::bigint OR EXISTS (
        SELECT 1 FROM recruitment_submission_links links JOIN applications a ON a.id=links.application_id
        WHERE links.submission_id=s.id AND ${atsPredicate("a")}
      )) AND ${sheetMatch}
    ORDER BY s.submitted_on DESC,s.id DESC LIMIT 30`,
  [canSeeAll(access), access.user_id, email ? identityKey(`email:${email}`) : null, phoneLookup ? identityKey(`phone:${phone}`) : null,
    name, sheetId ?? (/^\d{1,7}$/.test(term) ? term : null), atsId]);
  const ats = await db.query(`SELECT c.id,c.full_name,c.skills,c.location,
    ${candidateAccessPredicate("c","$2")} AS can_open_profile,
    COALESCE(jsonb_agg(jsonb_build_object('id',a.id,'client',j.company,'role',j.title,'stage',COALESCE(a.stage,a.status),
      'interview_datetime',CASE WHEN a.interview_scheduled THEN a.interview_datetime END,
      'interview_round_status',a.interview_round_status,
      'interview_history',COALESCE(rounds.events,'[]'::jsonb),'match',checks.score)
      ORDER BY a.id DESC) FILTER(WHERE a.id IS NOT NULL),'[]'::jsonb) AS applications
    FROM candidates c LEFT JOIN applications a ON a.candidate_id=c.id LEFT JOIN jobs j ON j.id=a.job_id
    LEFT JOIN LATERAL (SELECT jsonb_agg(e) AS events FROM (
      SELECT event_type,previous_round_label,new_round_label,created_at FROM application_interview_round_events
      WHERE application_id=a.id ORDER BY created_at DESC LIMIT 12) e) rounds ON TRUE
    LEFT JOIN LATERAL (SELECT CASE WHEN ($1::boolean OR created_by_user_id=$2::bigint) THEN match_score END AS score
      FROM single_candidate_match_checks WHERE job_id=a.job_id AND candidate_id=c.id ORDER BY id DESC LIMIT 1) checks ON TRUE
    WHERE (${atsPredicate("a")} OR a.id IS NULL AND c.created_by_user_id=$2::bigint) AND (
      ($3::text IS NOT NULL AND lower(trim(c.email))=$3)
      OR ($4::text IS NOT NULL AND regexp_replace(regexp_replace(COALESCE(c.phone,''),'[^0-9]','','g'),'^(0091|91)(?=[0-9]{10}$)','')=$4)
      OR ($5::text IS NOT NULL AND ${exactName ? "lower(regexp_replace(trim(c.full_name),'[[:space:]]+',' ','g'))=lower($5)" : "strpos(lower(c.full_name),lower($5))>0"})
      OR ($6::bigint IS NOT NULL AND c.id=$6))
    GROUP BY c.id,c.full_name ORDER BY c.full_name,c.id LIMIT 30`,
  [canSeeAll(access), access.user_id, email || null, phoneLookup ? phone : null,
    name, atsId]);
  return { sheet: sheet.rows, ats: ats.rows, ...freshness(await readSource(db), new Date()) };
}
