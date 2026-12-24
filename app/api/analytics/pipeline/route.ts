import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { operationsPeriod, periodPredicate } from "@/lib/operationsPeriod";
import { hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STAGES = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] as const;

export async function GET(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (access.permissions["pipeline.view"] === false && access.permissions["jobs.view"] === false) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const url = new URL(request.url);
    const period = operationsPeriod(url.searchParams);
    if (!period) return NextResponse.json({ error: "Enter a valid date range." }, { status: 400 });
    const scopeMine = url.searchParams.get("scope") === "mine";
    const canViewAllPipeline =
      access.role === "admin" ||
      access.role === "workspace_owner" ||
      access.access_scope === "all" ||
      access.permissions["pipeline.view"] !== false;
    const isUnscoped = canViewAllPipeline && !scopeMine;
    const uid = access.user_id;

    const hasTeamTable = isUnscoped ? false : await hasJobTeamTable();

    const ownerOrTeam = hasTeamTable
      ? `(a.assigned_recruiter_user_id = $1 OR j.created_by_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1))`
      : `(a.assigned_recruiter_user_id = $1 OR j.created_by_user_id = $1)`;
    const jobWhere = isUnscoped ? "TRUE" : ownerOrTeam;
    const baseParams: (string | number)[] = isUnscoped ? [] : [uid];
    const applicationParams = [...baseParams];
    const dateFilter = periodPredicate("a.created_at", period, applicationParams);

    // Stage counts
    const stageRes = await query(
      `SELECT a.stage, COUNT(*)::int AS count
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere} ${dateFilter}
       GROUP BY a.stage`,
      applicationParams
    );
    const stageCounts: Record<string, number> = {};
    for (const s of STAGES) stageCounts[s] = 0;
    for (const r of stageRes.rows as Array<{ stage: string; count: number }>) {
      stageCounts[r.stage] = r.count;
    }

    // Avg time in each stage (days since last update for current occupants)
    const avgTimeRes = await query(
      `SELECT a.stage,
              AVG(EXTRACT(EPOCH FROM (NOW() - a.updated_at)) / 86400)::numeric(10,1) AS avg_days
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere} ${dateFilter}
         AND a.stage NOT IN ('Selected', 'Rejected', 'Screening Failed')
       GROUP BY a.stage`,
      applicationParams
    );
    const avgTime: Record<string, number> = {};
    for (const r of avgTimeRes.rows as Array<{ stage: string; avg_days: string }>) {
      avgTime[r.stage] = Number(r.avg_days);
    }

    // Stage transition velocity (how many days between creation and reaching each stage)
    const velocityRes = await query(
      `SELECT a.stage,
              AVG(EXTRACT(EPOCH FROM (a.updated_at - a.created_at)) / 86400)::numeric(10,1) AS avg_days_to_reach
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere} ${dateFilter}
       GROUP BY a.stage`,
      applicationParams
    );
    const velocity: Record<string, number> = {};
    for (const r of velocityRes.rows as Array<{ stage: string; avg_days_to_reach: string }>) {
      velocity[r.stage] = Number(r.avg_days_to_reach);
    }

    // Bottleneck detection (active stages exclude terminal Selected, Rejected, Screening Failed)
    const bottlenecks: Array<{ stage: string; reason: string; severity: "high" | "medium" | "low" }> = [];
    const activeStages = STAGES.filter(
      (s) => s !== "Selected" && s !== "Rejected" && s !== "Screening Failed"
    );
    const totalActive = activeStages.reduce((sum, s) => sum + (stageCounts[s] ?? 0), 0);

    for (const stage of activeStages) {
      const count = stageCounts[stage] ?? 0;
      const days = avgTime[stage] ?? 0;

      if (totalActive > 0 && count / totalActive > 0.5) {
        bottlenecks.push({
          stage,
          reason: `${Math.round((count / totalActive) * 100)}% of active candidates stuck here`,
          severity: "high",
        });
      } else if (days > 7) {
        bottlenecks.push({
          stage,
          reason: `Average ${days.toFixed(1)} days in stage`,
          severity: days > 14 ? "high" : "medium",
        });
      }
    }

    // Cumulative forward funnel conversion (Screening Failed reached Screening).
    const applied = stageCounts["Applied"] ?? 0;
    const screening = stageCounts["Screening"] ?? 0;
    const screeningFailed = stageCounts["Screening Failed"] ?? 0;
    const interview = stageCounts["Interview"] ?? 0;
    const selected = stageCounts["Selected"] ?? 0;

    const reachedScreening = screening + screeningFailed + interview + selected;
    const reachedApplied = applied + reachedScreening;
    const reachedInterview = interview + selected;

    const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 100) : 0);
    const flow: Array<{ from: string; to: string; conversion_pct: number }> = [
      { from: "Applied", to: "Screening", conversion_pct: pct(reachedScreening, reachedApplied) },
      { from: "Screening", to: "Interview", conversion_pct: pct(reachedInterview, reachedScreening) },
      { from: "Interview", to: "Selected", conversion_pct: pct(selected, reachedInterview) },
    ];

    return NextResponse.json({
      stage_counts: stageCounts,
      avg_time_in_stage: avgTime,
      stage_velocity: velocity,
      bottlenecks,
      flow,
    });
  } catch (error) {
    console.error("analytics/pipeline GET", error);
    return NextResponse.json({ error: "Failed to load pipeline analytics" }, { status: 500 });
  }
}
