import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { getSlaSettings } from "@/lib/slaSettings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Operational SLA-style signals: stale time-in-stage, overdue scheduled interviews.
 */
export async function GET() {
  try {
    const auth = await requirePermission("pipeline.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const sla = await getSlaSettings();
    const staleDays = sla.stale_in_stage_days;
    const interviewStaleHours = sla.interview_overdue_hours;
    const hasTeam = await hasJobTeamTable();
    const accessClause = applicationAccessPredicate("a", "$2", hasTeam);

    const [staleRes, staleInterviewRes] = await Promise.all([
      query(
        `
        SELECT COUNT(*)::int AS n
        FROM applications a
        WHERE a.stage NOT IN ('Selected', 'Rejected')
          AND a.updated_at < NOW() - ($1::int * INTERVAL '1 day')
          AND ${accessClause}
        `,
        [staleDays, auth.access.user_id]
      ),
      query(
        `
        SELECT COUNT(*)::int AS n
        FROM applications a
        WHERE a.stage = 'Interview'
          AND a.interview_scheduled = TRUE
          AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
          AND a.interview_datetime IS NOT NULL
          AND a.interview_datetime < NOW() - ($1::int * INTERVAL '1 hour')
          AND ${accessClause}
        `,
        [interviewStaleHours, auth.access.user_id]
      ),
    ]);

    return NextResponse.json({
      stale_in_stage_over_days: staleRes.rows?.[0]?.n ?? 0,
      stale_days_threshold: staleDays,
      interview_overdue_after_hours: staleInterviewRes.rows?.[0]?.n ?? 0,
      interview_stale_hours_threshold: interviewStaleHours,
    });
  } catch (e) {
    console.error("dashboard/sla GET", e);
    return NextResponse.json({ error: "Failed to load SLA summary" }, { status: 500 });
  }
}
