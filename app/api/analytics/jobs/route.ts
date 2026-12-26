import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { operationsPeriod, periodPredicate } from "@/lib/operationsPeriod";
import { hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function computeCumulativeDropoffs(row: Record<string, unknown>) {
  const applied = Number(row.applied) || 0;
  const screening = Number(row.screening) || 0;
  const screeningFailed = Number(row.screening_failed) || 0;
  const interview = Number(row.interview) || 0;
  const selected = Number(row.selected) || 0;

  const reachedInterview = interview + selected;
  const reachedScreening = screening + screeningFailed + reachedInterview;
  const reachedApplied = applied + reachedScreening;

  const drop = (num: number, den: number) => (den > 0 ? Math.round(((den - num) / den) * 100) : 0);
  return {
    applied_to_screening: drop(reachedScreening, reachedApplied),
    screening_to_interview: drop(reachedInterview, reachedScreening),
    interview_to_selected: drop(selected, reachedInterview),
  };
}

export async function GET(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    if (access.permissions["analytics.view"] !== true) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const { searchParams } = new URL(request.url);
    const jobIdRaw = searchParams.get("job_id");
    const period = operationsPeriod(searchParams);
    if (!period) return NextResponse.json({ error: "Enter a valid date range." }, { status: 400, headers: NO_STORE_HEADERS });

    const isUnscoped = access.role === "workspace_owner" || access.access_scope === "all";
    const uid = access.user_id;
    const hasTeamTable = isUnscoped ? false : await hasJobTeamTable();

    const ownerOrTeam = hasTeamTable
      ? `(j.created_by_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1))`
      : `j.created_by_user_id = $1`;
    const jobWhere = isUnscoped ? "TRUE" : ownerOrTeam;
    const baseParams: (string | number)[] = isUnscoped ? [] : [uid];
    const applicationParams = [...baseParams];
    const dateFilter = periodPredicate("a.created_at", period, applicationParams);

    if (jobIdRaw !== null && jobIdRaw.trim() !== "") {
      const jid = parsePositiveInt(jobIdRaw);
      if (!jid) return NextResponse.json({ error: "Invalid job_id" }, { status: 400, headers: NO_STORE_HEADERS });

      const params = [...applicationParams, jid];
      const idx = params.length;
      const res = await query(
        `SELECT
           j.id, j.title, j.company, j.status, j.created_at,
           COUNT(a.id)::int AS total,
           COUNT(a.id) FILTER (WHERE a.stage = 'Applied')::int AS applied,
           COUNT(a.id) FILTER (WHERE a.stage = 'Screening')::int AS screening,
           COUNT(a.id) FILTER (WHERE a.stage = 'Screening Failed')::int AS screening_failed,
           COUNT(a.id) FILTER (WHERE a.stage = 'Interview')::int AS interview,
           COUNT(a.id) FILTER (WHERE a.stage = 'Selected')::int AS selected,
           COUNT(a.id) FILTER (WHERE a.stage = 'Rejected')::int AS rejected,
           MIN(a.created_at) AS first_application_at,
           MAX(a.updated_at) AS last_activity_at,
           EXTRACT(DAY FROM NOW() - j.created_at)::int AS days_open
         FROM jobs j
         LEFT JOIN applications a ON a.job_id = j.id ${dateFilter}
         WHERE j.id = $${idx} AND ${jobWhere}
         GROUP BY j.id, j.title, j.company, j.status, j.created_at`,
        params,
      );
      if (res.rowCount === 0) return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE_HEADERS });

      const row = res.rows[0] as Record<string, unknown>;
      const timeToFirst =
        row.first_application_at && row.created_at
          ? Math.max(0, Math.round((new Date(row.first_application_at as string).getTime() - new Date(row.created_at as string).getTime()) / 86_400_000))
          : null;

      return NextResponse.json(
        { job: { ...row, dropoffs: computeCumulativeDropoffs(row), time_to_first_candidate_days: timeToFirst } },
        { headers: NO_STORE_HEADERS },
      );
    }

    const res = await query(
      `SELECT
         j.id, j.title, j.company, j.status, j.created_at,
         COUNT(a.id)::int AS total,
         COUNT(a.id) FILTER (WHERE a.stage = 'Applied')::int AS applied,
         COUNT(a.id) FILTER (WHERE a.stage = 'Screening')::int AS screening,
         COUNT(a.id) FILTER (WHERE a.stage = 'Screening Failed')::int AS screening_failed,
         COUNT(a.id) FILTER (WHERE a.stage = 'Interview')::int AS interview,
         COUNT(a.id) FILTER (WHERE a.stage = 'Selected')::int AS selected,
         COUNT(a.id) FILTER (WHERE a.stage = 'Rejected')::int AS rejected,
         EXTRACT(DAY FROM NOW() - j.created_at)::int AS days_open,
         MIN(a.created_at) AS first_application_at,
         MAX(a.updated_at) AS last_activity_at
       FROM jobs j
       LEFT JOIN applications a ON a.job_id = j.id ${dateFilter}
       WHERE ${jobWhere}
       GROUP BY j.id, j.title, j.company, j.status, j.created_at
       ORDER BY j.created_at DESC NULLS LAST`,
      applicationParams,
    );

    const jobs = (res.rows as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      dropoffs: computeCumulativeDropoffs(row),
    }));

    return NextResponse.json({ jobs }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("analytics/jobs GET", error);
    return NextResponse.json({ error: "Failed to load job analytics" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
