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

    const isLeadOrAdmin = access.role === "workspace_owner" || access.access_scope === "all";
    const { searchParams } = new URL(request.url);
    const period = operationsPeriod(searchParams);
    if (!period) return NextResponse.json({ error: "Enter a valid date range." }, { status: 400, headers: NO_STORE_HEADERS });

    const hasTeamTable = await hasJobTeamTable();
    const params: (string | number)[] = [];
    const dateFilter = periodPredicate("a.created_at", period, params);

    let userFilter = "";
    if (!isLeadOrAdmin) {
      params.push(access.user_id);
      userFilter = `AND u.id = $${params.length}`;
    }

    const ownerOrTeam = hasTeamTable
      ? `(j.created_by_user_id = u.id OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = u.id))`
      : `j.created_by_user_id = u.id`;

    // Batched aggregation — eliminates N+1 per-user loops.
    const res = await query(
      `SELECT
         u.id AS user_id,
         COALESCE(u.full_name, 'Unknown') AS full_name,
         u.email,
         COUNT(DISTINCT j.id)::int AS assigned_jds,
         COUNT(DISTINCT j.id) FILTER (WHERE LOWER(COALESCE(j.status, 'open')) IN ('open', 'pending approval'))::int AS active_jds,
         COUNT(DISTINCT j.id) FILTER (WHERE LOWER(COALESCE(j.status, 'open')) IN ('closed', 'filled'))::int AS closures,
         COUNT(DISTINCT a.id)::int AS candidates_submitted,
         COUNT(DISTINCT a.id) FILTER (WHERE a.interview_scheduled = TRUE OR a.stage IN ('Interview', 'Selected'))::int AS interviews_scheduled,
         COUNT(DISTINCT a.id) FILTER (WHERE a.stage = 'Selected')::int AS selected,
         COUNT(DISTINCT a.id) FILTER (WHERE a.stage = 'Rejected')::int AS rejected
       FROM users u
       JOIN jobs j ON (${ownerOrTeam} OR EXISTS (
         SELECT 1 FROM applications a2 WHERE a2.job_id = j.id AND a2.assigned_recruiter_user_id = u.id
       ))
       LEFT JOIN applications a ON a.job_id = j.id
         AND (${ownerOrTeam} OR a.assigned_recruiter_user_id = u.id)
         ${dateFilter}
       WHERE COALESCE(u.is_active, TRUE) = TRUE
         ${userFilter}
       GROUP BY u.id, u.full_name, u.email
       HAVING COUNT(DISTINCT j.id) > 0
       ORDER BY selected DESC, closures DESC, u.id ASC`,
      params,
    );

    const recruiters = (res.rows as Array<Record<string, unknown>>).map((r) => {
      const submitted = Number(r.candidates_submitted) || 0;
      const interviews = Number(r.interviews_scheduled) || 0;
      const selected = Number(r.selected) || 0;
      return {
        user_id: Number(r.user_id),
        full_name: String(r.full_name || "Unknown"),
        email: String(r.email || ""),
        assigned_jds: Number(r.assigned_jds) || 0,
        active_jds: Number(r.active_jds) || 0,
        candidates_submitted: submitted,
        interviews_scheduled: interviews,
        closures: Number(r.closures) || 0,
        selected,
        rejected: Number(r.rejected) || 0,
        submit_to_interview_pct: submitted > 0 ? Math.min(100, Math.round((interviews / submitted) * 100)) : 0,
        interview_to_selected_pct: interviews > 0 ? Math.min(100, Math.round((selected / interviews) * 100)) : 0,
        avg_days_to_submit: null as number | null,
        avg_days_to_close: null as number | null,
      };
    });

    return NextResponse.json({ recruiters }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("analytics/recruiters GET", error);
    return NextResponse.json({ error: "Failed to load recruiter analytics" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
