import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { operationsPeriod, periodPredicate } from "@/lib/operationsPeriod";
import { hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";
import { findLeaveRebalanceSuggestions } from "@/lib/recruiter/leaveRebalancer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

let cachedAssignedCol: { value: boolean; at: number } | null = null;
async function detectAssignedRecruiterColumn(): Promise<boolean> {
  if (cachedAssignedCol && Date.now() - cachedAssignedCol.at < 60_000) return cachedAssignedCol.value;
  try {
    await query(`SELECT assigned_recruiter_user_id FROM applications LIMIT 0`, []);
    cachedAssignedCol = { value: true, at: Date.now() };
    return true;
  } catch {
    cachedAssignedCol = { value: false, at: Date.now() };
    return false;
  }
}

export async function GET(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    if (access.permissions["more_modules.view"] !== true) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const isLeadOrAdmin = access.role === "workspace_owner" || access.role === "admin" || access.access_scope === "all";
    const { searchParams } = new URL(request.url);
    const drillUserIdRaw = searchParams.get("user_id");
    const period = operationsPeriod(searchParams);
    if (!period) return NextResponse.json({ error: "Enter a valid date range." }, { status: 400, headers: NO_STORE_HEADERS });

    const hasTeamTable = await hasJobTeamTable();
    const useAssignedRecruiter = await detectAssignedRecruiterColumn();

    if (drillUserIdRaw !== null && drillUserIdRaw.trim() !== "") {
      const uid = parsePositiveInt(drillUserIdRaw);
      if (!uid) return NextResponse.json({ error: "Invalid user_id" }, { status: 400, headers: NO_STORE_HEADERS });
      if (!isLeadOrAdmin && uid !== access.user_id) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
      }

      const own = hasTeamTable
        ? `(j.created_by_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1))`
        : `j.created_by_user_id = $1`;
      const jobScope = useAssignedRecruiter
        ? `${own} OR EXISTS (SELECT 1 FROM applications a_scope WHERE a_scope.job_id = j.id AND a_scope.assigned_recruiter_user_id = $1)`
        : own;
      const joinCond = useAssignedRecruiter
        ? `a.job_id = j.id AND (${own} OR a.assigned_recruiter_user_id = $1)`
        : `a.job_id = j.id`;
      const teamRoleSql = hasTeamTable
        ? `CASE
            WHEN j.created_by_user_id = $1 THEN 'owner'
            WHEN EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1) THEN
              COALESCE((SELECT jt.role FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1 LIMIT 1), 'recruiter')
            ELSE 'assigned'
          END`
        : `CASE WHEN j.created_by_user_id = $1 THEN 'owner' ELSE 'assigned' END`;

      const params: (string | number)[] = [uid];
      const dateFilter = periodPredicate("a.created_at", period, params);
      const jobsRes = await query(
        `SELECT
           j.id AS job_id,
           j.title,
           j.company,
           j.status,
           COUNT(a.id)::int AS total_applications,
           COUNT(a.id) FILTER (WHERE a.stage = 'Applied')::int AS applied,
           COUNT(a.id) FILTER (WHERE a.stage = 'Screening')::int AS screening,
           COUNT(a.id) FILTER (WHERE a.stage = 'Interview')::int AS interview,
           COUNT(a.id) FILTER (WHERE a.stage = 'Selected')::int AS selected,
           COUNT(a.id) FILTER (WHERE a.stage = 'Rejected')::int AS rejected,
           MAX(a.updated_at) AS last_activity_at,
           ${teamRoleSql} AS team_role
         FROM jobs j
         LEFT JOIN applications a ON ${joinCond} ${dateFilter}
         WHERE ${jobScope}
         GROUP BY j.id, j.title, j.company, j.status
         ORDER BY j.created_at DESC NULLS LAST`,
        params,
      );

      return NextResponse.json({ jobs: jobsRes.rows }, { headers: NO_STORE_HEADERS });
    }

    // Batched aggregate view (eliminates N+1 queries).
    const ownU = hasTeamTable
      ? `(j.created_by_user_id = u.id OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = u.id))`
      : `j.created_by_user_id = u.id`;
    const jobScopeU = useAssignedRecruiter
      ? `(${ownU} OR EXISTS (SELECT 1 FROM applications a_scope WHERE a_scope.job_id = j.id AND a_scope.assigned_recruiter_user_id = u.id))`
      : ownU;
    const appMatchU = useAssignedRecruiter ? `(${ownU} OR a.assigned_recruiter_user_id = u.id)` : `TRUE`;

    const params: (string | number)[] = [];
    const dateFilter = periodPredicate("a.created_at", period, params);
    let userWhere = "";
    if (!isLeadOrAdmin) {
      params.push(access.user_id);
      userWhere = `AND u.id = $${params.length}`;
    }

    const res = await query(
      `SELECT
         u.id AS user_id,
         u.email,
         COALESCE(u.full_name, '') AS full_name,
         COUNT(DISTINCT j.id)::int AS assigned_jds,
         COUNT(DISTINCT j.id) FILTER (WHERE LOWER(COALESCE(j.status, 'open')) IN ('open', 'pending approval'))::int AS active_jds,
         COUNT(DISTINCT a.id)::int AS total_applications,
         COUNT(DISTINCT a.id) FILTER (WHERE a.stage = 'Applied')::int AS applied,
         COUNT(DISTINCT a.id) FILTER (WHERE a.stage = 'Screening')::int AS screening,
         COUNT(DISTINCT a.id) FILTER (WHERE a.stage = 'Interview')::int AS interview,
         COUNT(DISTINCT a.id) FILTER (WHERE a.stage = 'Selected')::int AS selected,
         COUNT(DISTINCT a.id) FILTER (WHERE a.stage = 'Rejected')::int AS rejected,
         COUNT(DISTINCT a.id) FILTER (
           WHERE a.stage = 'Interview'
             AND a.interview_scheduled = TRUE
             AND COALESCE(a.interview_no_show, FALSE) = FALSE
             AND (a.interview_datetime AT TIME ZONE 'Asia/Kolkata')::date >= date_trunc('week', (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::date
             AND (a.interview_datetime AT TIME ZONE 'Asia/Kolkata')::date < date_trunc('week', (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::date + 7
         )::int AS interviews_this_week,
         MAX(a.updated_at) AS last_activity_at
       FROM users u
       JOIN jobs j ON ${jobScopeU}
       LEFT JOIN applications a ON a.job_id = j.id AND ${appMatchU} ${dateFilter}
       WHERE COALESCE(u.is_active, TRUE) = TRUE
         ${userWhere}
       GROUP BY u.id, u.email, u.full_name
       HAVING COUNT(DISTINCT j.id) > 0
       ORDER BY active_jds DESC, assigned_jds DESC`,
      params,
    );

    const recruiters = res.rows as Array<{
      user_id: number;
      email: string;
      full_name: string;
      total_applications: number;
      interviews_this_week: number;
    }>;
    const rebalance_suggestions = isLeadOrAdmin
      ? await findLeaveRebalanceSuggestions(recruiters)
      : [];

    return NextResponse.json({ recruiters: res.rows, rebalance_suggestions }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("workload GET", error);
    return NextResponse.json({ error: "Failed to load workload" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
