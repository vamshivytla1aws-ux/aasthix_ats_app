import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { jobAccessPredicate, candidateAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const canJobs = access.permissions["jobs.view"] === true;
  const canCandidates = access.permissions["candidates.view"] === true;
  const canPipeline = access.permissions["pipeline.view"] === true;
  if (!canJobs && !canCandidates && !canPipeline && access.permissions["dashboard.view"] !== true) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const hasTeam = await hasJobTeamTable();
  const partialErrors: string[] = [];

  let openJobs = 0;
  let closedJobs = 0;
  let totalCandidates = 0;
  let totalApplications = 0;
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
             COUNT(*) FILTER (WHERE LOWER(COALESCE(j.status, 'Open')) = 'closed')::int AS closed_jobs
           FROM jobs j
           WHERE ${jobAccessPredicate("j", "$1")}`,
          [access.user_id],
        )
          .then((res) => {
            openJobs = Number(res.rows[0]?.open_jobs || 0);
            closedJobs = Number(res.rows[0]?.closed_jobs || 0);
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
          `SELECT a.stage, COUNT(*)::int AS cnt
           FROM applications a
           WHERE ${applicationAccessPredicate("a", "$1", hasTeam)}
           GROUP BY a.stage`,
          [access.user_id],
        )
          .then((res) => {
            for (const row of res.rows as Array<{ stage: string; cnt: number }>) {
              const cnt = Number(row.cnt || 0);
              totalApplications += cnt;
              if (row.stage in stageCounts) stageCounts[row.stage] = cnt;
            }
          })
          .catch(() => {
            partialErrors.push("applications");
          })
      : Promise.resolve(),
  ]);

  const conversionRate = totalApplications ? Math.round((stageCounts.Selected / totalApplications) * 100) : 0;

  return NextResponse.json({
    jobs: { open: openJobs, closed: closedJobs, allowed: canJobs },
    candidates: { total: totalCandidates, allowed: canCandidates },
    applications: {
      total: totalApplications,
      per_stage: stageCounts,
      conversion_rate: conversionRate,
      allowed: canPipeline,
    },
    partial_errors: partialErrors,
  });
}
