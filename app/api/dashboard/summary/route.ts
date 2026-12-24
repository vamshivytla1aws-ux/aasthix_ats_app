import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { jobAccessPredicate, candidateAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const ACTIVE_JOB_FILTER = "LOWER(COALESCE(j.status, 'Open')) NOT IN ('closed', 'filled', 'on hold', 'draft')";

export async function GET() {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });

  const canJobs = access.permissions["jobs.view"] === true;
  const canCandidates = access.permissions["candidates.view"] === true;
  const canPipeline = access.permissions["pipeline.view"] === true;
  if (!canJobs && !canCandidates && !canPipeline && access.permissions["dashboard.view"] !== true) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  }

  const hasTeam = canPipeline ? await hasJobTeamTable() : false;
  const partialErrors: string[] = [];

  let openJobs = 0;
  let closedJobs = 0;
  let draftJobs = 0;
  let pendingApprovalJobs = 0;
  let onHoldJobs = 0;
  let filledJobs = 0;
  let totalCandidates = 0;
  let totalApplications = 0;
  let activeApplications = 0;
  let unknownStageCount = 0;
  const stageCounts: Record<string, number> = {
    Applied: 0,
    Screening: 0,
    "Screening Failed": 0,
    Interview: 0,
    Selected: 0,
    Rejected: 0,
  };

  await Promise.all([
    canJobs
      ? query(
          `SELECT
             COUNT(*) FILTER (WHERE LOWER(COALESCE(j.status, 'Open')) = 'open')::int AS open_jobs,
             COUNT(*) FILTER (WHERE LOWER(COALESCE(j.status, 'Open')) = 'closed')::int AS closed_jobs,
             COUNT(*) FILTER (WHERE LOWER(COALESCE(j.status, 'Open')) = 'draft')::int AS draft_jobs,
             COUNT(*) FILTER (WHERE LOWER(COALESCE(j.status, 'Open')) = 'pending approval')::int AS pending_approval_jobs,
             COUNT(*) FILTER (WHERE LOWER(COALESCE(j.status, 'Open')) = 'on hold')::int AS on_hold_jobs,
             COUNT(*) FILTER (WHERE LOWER(COALESCE(j.status, 'Open')) = 'filled')::int AS filled_jobs
           FROM jobs j
           WHERE ${jobAccessPredicate("j", "$1")}`,
          [access.user_id],
        )
          .then((res) => {
            openJobs = Number(res.rows[0]?.open_jobs || 0);
            closedJobs = Number(res.rows[0]?.closed_jobs || 0);
            draftJobs = Number(res.rows[0]?.draft_jobs || 0);
            pendingApprovalJobs = Number(res.rows[0]?.pending_approval_jobs || 0);
            onHoldJobs = Number(res.rows[0]?.on_hold_jobs || 0);
            filledJobs = Number(res.rows[0]?.filled_jobs || 0);
          })
          .catch(() => {
            partialErrors.push("jobs");
          })
      : Promise.resolve(),
    canCandidates
      ? query(
          `SELECT COUNT(*)::int AS total_candidates
           FROM candidates c
           WHERE ${candidateAccessPredicate("c", "$1")}`,
          [access.user_id],
        )
          .then((res) => {
            totalCandidates = Number(res.rows[0]?.total_candidates || 0);
          })
          .catch(() => {
            partialErrors.push("candidates");
          })
      : Promise.resolve(),
    canPipeline
      ? query(
          `SELECT
             a.stage,
             COUNT(*)::int AS cnt,
             COUNT(*) FILTER (WHERE ${ACTIVE_JOB_FILTER} AND a.stage NOT IN ('Selected', 'Rejected', 'Screening Failed'))::int AS active_cnt
           FROM applications a
           JOIN jobs j ON j.id = a.job_id
           WHERE ${applicationAccessPredicate("a", "$1", hasTeam)}
           GROUP BY a.stage`,
          [access.user_id],
        )
          .then((res) => {
            for (const row of res.rows as Array<{ stage: string; cnt: number; active_cnt: number }>) {
              const cnt = Number(row.cnt || 0);
              totalApplications += cnt;
              activeApplications += Number(row.active_cnt || 0);
              if (row.stage in stageCounts) stageCounts[row.stage] = cnt;
              else unknownStageCount += cnt;
            }
          })
          .catch(() => {
            partialErrors.push("applications");
          })
      : Promise.resolve(),
  ]);

  const conversionRate = totalApplications ? Math.round((stageCounts.Selected / totalApplications) * 100) : 0;

  return NextResponse.json(
    {
      jobs: {
        open: openJobs,
        closed: closedJobs,
        draft: draftJobs,
        pending_approval: pendingApprovalJobs,
        on_hold: onHoldJobs,
        filled: filledJobs,
        allowed: canJobs,
      },
      candidates: { total: totalCandidates, allowed: canCandidates },
      applications: {
        total: totalApplications,
        active_total: activeApplications,
        unknown_stage_count: unknownStageCount,
        per_stage: stageCounts,
        conversion_rate: conversionRate,
        conversion_denominator: "total_applications",
        allowed: canPipeline,
      },
      generated_at: new Date().toISOString(),
      partial_errors: partialErrors,
    },
    { headers: NO_STORE_HEADERS },
  );
}
