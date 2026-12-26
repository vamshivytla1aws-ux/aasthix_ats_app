import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { operationsPeriod, periodPredicate } from "@/lib/operationsPeriod";
import { hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    if (access.permissions["analytics.view"] !== true) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const { searchParams } = new URL(request.url);
    const period = operationsPeriod(searchParams);
    if (!period) return NextResponse.json({ error: "Enter a valid date range." }, { status: 400, headers: NO_STORE_HEADERS });

    const isUnscoped = access.role === "workspace_owner" || access.role === "admin" || access.access_scope === "all";
    const uid = access.user_id;
    const hasTeamTable = isUnscoped ? false : await hasJobTeamTable();

    const ownerOrTeam = hasTeamTable
      ? `(j.created_by_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1))`
      : `j.created_by_user_id = $1`;
    const jobWhere = isUnscoped ? "TRUE" : ownerOrTeam;
    const baseParams: (string | number)[] = isUnscoped ? [] : [uid];
    const applicationParams = [...baseParams];
    const dateFilter = periodPredicate("a.created_at", period, applicationParams);

    const summaryRes = await query(
      `SELECT
         COUNT(DISTINCT j.id)::int AS total_jobs,
         COUNT(DISTINCT j.id) FILTER (WHERE LOWER(COALESCE(j.status,'open')) IN ('open','pending approval'))::int AS active_jobs,
         COUNT(DISTINCT j.id) FILTER (WHERE LOWER(COALESCE(j.status,'open')) IN ('closed','filled'))::int AS closed_jobs,
         COUNT(DISTINCT a.candidate_id)::int AS total_candidates,
         COUNT(a.id)::int AS total_applications,
         COUNT(a.id) FILTER (WHERE a.stage = 'Selected')::int AS offers_released,
         COUNT(a.id) FILTER (
           WHERE a.stage = 'Selected'
             AND (a.updated_at AT TIME ZONE 'Asia/Kolkata')::date >= date_trunc('month', (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::date
         )::int AS closures_this_month
       FROM jobs j
       LEFT JOIN applications a ON a.job_id = j.id ${dateFilter}
       WHERE ${jobWhere}`,
      applicationParams,
    );
    const summary = summaryRes.rows[0] as Record<string, number>;

    const itRes = await query(
      `SELECT COUNT(*)::int AS n
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere}
         AND a.stage = 'Interview'
         AND a.interview_scheduled = TRUE
         AND COALESCE(a.interview_no_show, FALSE) = FALSE
         AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
         AND (a.interview_datetime AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date`,
      baseParams,
    );
    const interviewsToday = Number(itRes.rows[0]?.n ?? 0);

    const funnelRes = await query(
      `SELECT
         COUNT(a.id) FILTER (WHERE a.stage = 'Applied')::int AS applied,
         COUNT(a.id) FILTER (WHERE a.stage = 'Screening')::int AS screening,
         COUNT(a.id) FILTER (WHERE a.stage = 'Screening Failed')::int AS screening_failed,
         COUNT(a.id) FILTER (WHERE a.stage = 'Interview')::int AS interview,
         COUNT(a.id) FILTER (WHERE a.stage = 'Selected')::int AS selected,
         COUNT(a.id) FILTER (WHERE a.stage = 'Rejected')::int AS rejected
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere} ${dateFilter}`,
      applicationParams,
    );
    const funnel = funnelRes.rows[0] as Record<string, number>;

    // Pending feedback & inactive candidates reflect current operational backlog (not clipped by created_at window).
    const pfRes = await query(
      `SELECT COUNT(*)::int AS n
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere}
         AND a.stage = 'Interview'
         AND a.updated_at < NOW() - INTERVAL '2 days'`,
      baseParams,
    );
    const pendingFeedback = Number(pfRes.rows[0]?.n ?? 0);

    const icRes = await query(
      `SELECT COUNT(*)::int AS n
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere}
         AND a.stage NOT IN ('Selected', 'Rejected', 'Screening Failed')
         AND a.updated_at < NOW() - INTERVAL '3 days'`,
      baseParams,
    );
    const inactiveCandidates = Number(icRes.rows[0]?.n ?? 0);

    const trendRes = await query(
      `SELECT (a.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS date, COUNT(*)::int AS count
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere}
         ${dateFilter || "AND (a.created_at AT TIME ZONE 'Asia/Kolkata')::date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '30 days'"}
       GROUP BY (a.created_at AT TIME ZONE 'Asia/Kolkata')::date
       ORDER BY date`,
      applicationParams,
    );
    const trend = trendRes.rows as Array<{ date: string; count: number }>;

    const insights = generateInsights(summary, funnel, interviewsToday, pendingFeedback, inactiveCandidates);

    return NextResponse.json(
      {
        summary: {
          total_jobs: summary.total_jobs ?? 0,
          active_jobs: summary.active_jobs ?? 0,
          closed_jobs: summary.closed_jobs ?? 0,
          total_candidates: summary.total_candidates ?? 0,
          total_applications: summary.total_applications ?? 0,
          offers_released: summary.offers_released ?? 0,
          closures_this_month: summary.closures_this_month ?? 0,
          interviews_today: interviewsToday,
        },
        funnel,
        activity: {
          interviews_today: interviewsToday,
          pending_feedback: pendingFeedback,
          inactive_candidates: inactiveCandidates,
        },
        trend,
        insights,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("analytics/overview GET", error);
    return NextResponse.json({ error: "Failed to load overview" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

type InsightMsg = { type: "warning" | "success" | "info"; message: string };

function generateInsights(
  summary: Record<string, number>,
  funnel: Record<string, number>,
  interviewsToday: number,
  pendingFeedback: number,
  inactiveCandidates: number,
): InsightMsg[] {
  const insights: InsightMsg[] = [];
  const applied = funnel.applied ?? 0;
  const screening = funnel.screening ?? 0;
  const screeningFailed = funnel.screening_failed ?? 0;
  const interview = funnel.interview ?? 0;
  const selected = funnel.selected ?? 0;
  const rejected = funnel.rejected ?? 0;
  const total = applied + screening + screeningFailed + interview + selected + rejected;

  if (total > 0) {
    const screeningPct = (screening / total) * 100;
    if (screeningPct > 40) {
      insights.push({ type: "warning", message: `Screening stage is overloaded (${Math.round(screeningPct)}% of all applications)` });
    }

    const reachedInterview = interview + selected;
    const preInterviewTotal = applied + screening + screeningFailed + reachedInterview;
    if (preInterviewTotal > 0 && reachedInterview < preInterviewTotal) {
      const dropoff = ((preInterviewTotal - reachedInterview) / preInterviewTotal) * 100;
      if (dropoff > 70) {
        insights.push({ type: "warning", message: `High drop-off before interview stage (${Math.round(dropoff)}% haven't reached interview)` });
      }
    }

    if (reachedInterview > 0) {
      const selectionRate = (selected / reachedInterview) * 100;
      if (selectionRate > 50) {
        insights.push({ type: "success", message: `Strong interview-to-selection rate (${Math.round(selectionRate)}%)` });
      }
    }
  }

  if (pendingFeedback > 5) {
    insights.push({ type: "warning", message: `${pendingFeedback} candidates awaiting feedback for 2+ days` });
  }
  if (inactiveCandidates > 10) {
    insights.push({ type: "warning", message: `${inactiveCandidates} candidates have been inactive for 3+ days` });
  }
  if (interviewsToday > 0) {
    insights.push({ type: "info", message: `${interviewsToday} interview${interviewsToday > 1 ? "s" : ""} scheduled today (IST)` });
  }
  if ((summary.closures_this_month ?? 0) > 0) {
    insights.push({ type: "success", message: `${summary.closures_this_month} closure${summary.closures_this_month > 1 ? "s" : ""} this month` });
  }
  if ((summary.active_jobs ?? 0) > 0 && (summary.total_applications ?? 0) === 0) {
    insights.push({ type: "warning", message: "Active jobs have no applications yet" });
  }
  return insights;
}
