import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { getSlaSettings } from "@/lib/slaSettings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const ACTIVE_JOB_FILTER = "LOWER(COALESCE(j.status, 'Open')) NOT IN ('closed', 'filled', 'on hold', 'draft')";

/**
 * Operational SLA-style signals: stale time-in-stage, overdue scheduled interviews.
 */
export async function GET() {
  try {
    const auth = await requirePermission("pipeline.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const [sla, hasTeam] = await Promise.all([getSlaSettings(), hasJobTeamTable()]);
    const staleDays = sla.stale_in_stage_days;
    const interviewStaleHours = sla.interview_overdue_hours;
    const accessClause = applicationAccessPredicate("a", "$2", hasTeam);

    const [staleRes, staleInterviewRes, combinedRes] = await Promise.all([
      query(
        `
        SELECT COUNT(*)::int AS n
        FROM applications a
        JOIN jobs j ON j.id = a.job_id
        WHERE a.stage NOT IN ('Selected', 'Rejected', 'Screening Failed')
          AND ${ACTIVE_JOB_FILTER}
          AND a.updated_at < NOW() - ($1::int * INTERVAL '1 day')
          AND ${accessClause}
        `,
        [staleDays, auth.access.user_id]
      ),
      query(
        `
        SELECT COUNT(*)::int AS n
        FROM applications a
        JOIN jobs j ON j.id = a.job_id
        WHERE a.stage = 'Interview'
          AND ${ACTIVE_JOB_FILTER}
          AND a.interview_scheduled = TRUE
          AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
          AND COALESCE(a.interview_no_show, FALSE) = FALSE
          AND a.interview_datetime IS NOT NULL
          AND a.interview_datetime < NOW() - ($1::int * INTERVAL '1 hour')
          AND ${accessClause}
        `,
        [interviewStaleHours, auth.access.user_id]
      ),
      query(
        `
        SELECT COUNT(*)::int AS n
        FROM applications a
        JOIN jobs j ON j.id = a.job_id
        WHERE ${ACTIVE_JOB_FILTER}
          AND ${applicationAccessPredicate("a", "$3", hasTeam)}
          AND (
            (
              a.stage NOT IN ('Selected', 'Rejected', 'Screening Failed')
              AND a.updated_at < NOW() - ($1::int * INTERVAL '1 day')
            )
            OR (
              a.stage = 'Interview'
              AND a.interview_scheduled = TRUE
              AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
              AND COALESCE(a.interview_no_show, FALSE) = FALSE
              AND a.interview_datetime IS NOT NULL
              AND a.interview_datetime < NOW() - ($2::int * INTERVAL '1 hour')
            )
          )
        `,
        [staleDays, interviewStaleHours, auth.access.user_id]
      ),
    ]);

    return NextResponse.json(
      {
        stale_in_stage_over_days: Number(staleRes.rows?.[0]?.n ?? 0),
        stale_days_threshold: staleDays,
        interview_overdue_after_hours: Number(staleInterviewRes.rows?.[0]?.n ?? 0),
        interview_stale_hours_threshold: interviewStaleHours,
        combined_at_risk: Number(combinedRes.rows?.[0]?.n ?? 0),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (e) {
    console.error("dashboard/sla GET", e);
    return NextResponse.json({ error: "Failed to load SLA summary" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
