import { query } from "@/lib/db";
import type { RiskInsight } from "@/lib/phase3/types";
import { ATS_TIMEZONE } from "@/lib/timezones";
import { jobAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";

const MODEL_VERSION = "heuristic-v1";

function clampScore(value: number) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function confidenceFromScore(score: number): "low" | "medium" | "high" {
  if (score >= 75) return "high";
  if (score >= 45) return "medium";
  return "low";
}

function hoursAgo(value: string | null | undefined) {
  if (!value) return 999;
  const dt = new Date(value).getTime();
  if (!Number.isFinite(dt)) return 999;
  return Math.max(0, (Date.now() - dt) / (1000 * 60 * 60));
}

export async function recomputeApplicationRisks(limit = 1000) {
  const apps = await query(
    `SELECT id, stage, updated_at, interview_datetime, interview_no_show, interview_substatus
     FROM applications
     ORDER BY updated_at DESC
     LIMIT $1`,
    [limit]
  );

  for (const row of apps.rows as Array<{
    id: number;
    stage: string | null;
    updated_at: string;
    interview_datetime: string | null;
    interview_no_show: boolean | null;
    interview_substatus: string | null;
  }>) {
    const staleHours = hoursAgo(row.updated_at);
    const interviewMs = row.interview_datetime ? Date.parse(row.interview_datetime) : NaN;
    const interviewEtaHours = Number.isFinite(interviewMs) ? Math.abs((interviewMs - Date.now()) / (1000 * 60 * 60)) : 999;
    const reasons: string[] = [];
    let dropoffScore = 25;
    let noShowScore = 20;
    let slaScore = 20;

    if (staleHours > 72) {
      dropoffScore += 20;
      slaScore += 30;
      reasons.push("stage_stale_over_72h");
    }
    if (staleHours > 168) {
      dropoffScore += 20;
      slaScore += 20;
      reasons.push("stage_stale_over_7d");
    }
    if (row.stage === "Interview") {
      noShowScore += 20;
      reasons.push("in_interview_stage");
      if (interviewEtaHours <= 24) {
        noShowScore += 15;
        reasons.push("interview_within_24h");
      }
    }
    if (row.interview_no_show || row.interview_substatus === "no_show") {
      noShowScore += 35;
      reasons.push("prior_no_show_signal");
    }
    if (row.stage === "Applied" && staleHours > 48) {
      dropoffScore += 15;
      reasons.push("applied_without_progress");
    }

    const records = [
      { type: "application_dropoff_risk", score: clampScore(dropoffScore) },
      { type: "interview_no_show_risk", score: clampScore(noShowScore) },
      { type: "stage_sla_breach_risk", score: clampScore(slaScore) },
    ];

    for (const record of records) {
      await query(
        `INSERT INTO application_risk_insights
          (application_id, risk_type, risk_score, confidence_band, reason_codes, model_version, generated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, NOW())
         ON CONFLICT (application_id, risk_type)
         DO UPDATE SET
           risk_score = EXCLUDED.risk_score,
           confidence_band = EXCLUDED.confidence_band,
           reason_codes = EXCLUDED.reason_codes,
           model_version = EXCLUDED.model_version,
           generated_at = NOW()`,
        [row.id, record.type, record.score, confidenceFromScore(record.score), JSON.stringify(reasons.slice(0, 8)), MODEL_VERSION]
      );
    }
  }
}

export async function recomputeJobRisks(limit = 500) {
  const jobs = await query(
    `SELECT j.id,
            COUNT(a.id)::int AS total_apps,
            COUNT(*) FILTER (WHERE a.stage = 'Selected')::int AS selected_count,
            COUNT(*) FILTER (WHERE a.stage = 'Interview')::int AS interview_count,
            MIN(a.updated_at) AS oldest_app_update
     FROM jobs j
     LEFT JOIN applications a ON a.job_id = j.id
     GROUP BY j.id
     ORDER BY j.id DESC
     LIMIT $1`,
    [limit]
  );

  for (const row of jobs.rows as Array<{
    id: number;
    total_apps: number;
    selected_count: number;
    interview_count: number;
    oldest_app_update: string | null;
  }>) {
    let score = 20;
    const reasons: string[] = [];
    if (row.total_apps < 3) {
      score += 25;
      reasons.push("low_application_volume");
    }
    if (row.selected_count === 0 && row.interview_count > 3) {
      score += 25;
      reasons.push("interviews_without_selection");
    }
    if (hoursAgo(row.oldest_app_update) > 240) {
      score += 20;
      reasons.push("oldest_application_stale");
    }

    const riskScore = clampScore(score);
    await query(
      `INSERT INTO job_risk_insights
        (job_id, risk_type, risk_score, confidence_band, reason_codes, model_version, generated_at)
       VALUES ($1, 'job_fill_delay_risk', $2, $3, $4::jsonb, $5, NOW())
       ON CONFLICT (job_id, risk_type)
       DO UPDATE SET
         risk_score = EXCLUDED.risk_score,
         confidence_band = EXCLUDED.confidence_band,
         reason_codes = EXCLUDED.reason_codes,
         model_version = EXCLUDED.model_version,
         generated_at = NOW()`,
      [row.id, riskScore, confidenceFromScore(riskScore), JSON.stringify(reasons.slice(0, 8)), MODEL_VERSION]
    );
  }
}

export async function getApplicationRisks(applicationId?: number, viewerUserId?: number): Promise<RiskInsight[]> {
  try {
    const hasTeam = viewerUserId ? await hasJobTeamTable() : false;
    const params: unknown[] = [];
    const wheres: string[] = [];
    if (applicationId) {
      params.push(applicationId);
      wheres.push(`ari.application_id = $${params.length}`);
    }
    if (viewerUserId) {
      params.push(viewerUserId);
      wheres.push(applicationAccessPredicate("a", `$${params.length}`, hasTeam));
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
    const joinSql = viewerUserId ? "JOIN applications a ON a.id = ari.application_id" : "";
    const res = await query(
      `SELECT ari.application_id, ari.risk_type, ari.risk_score, ari.confidence_band, ari.reason_codes, ari.model_version, ari.generated_at
       FROM application_risk_insights ari
       ${joinSql}
       ${whereSql}
       ORDER BY ari.risk_score DESC, ari.generated_at DESC
       LIMIT 200`,
      params
    );
    return res.rows.map((row: any) => ({
      entity_type: "application",
      entity_id: Number(row.application_id),
      risk_type: String(row.risk_type),
      risk_score: Number(row.risk_score),
      confidence_band: row.confidence_band,
      reason_codes: Array.isArray(row.reason_codes) ? row.reason_codes : [],
      model_version: String(row.model_version || MODEL_VERSION),
      generated_at: row.generated_at ? new Date(row.generated_at).toISOString() : new Date().toISOString(),
      verification: {
        verified: true,
        definition_used: "Application risk based on stage/interview signals and freshness (heuristic-v1)",
        timezone_used: ATS_TIMEZONE,
        sample_ids: [Number(row.application_id)].filter(Number.isFinite),
        generated_at: row.generated_at ? new Date(row.generated_at).toISOString() : new Date().toISOString(),
      },
    }));
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") return [];
    throw error;
  }
}

export async function getJobRisks(jobId?: number, viewerUserId?: number): Promise<RiskInsight[]> {
  try {
    const params: unknown[] = [];
    const wheres: string[] = [];
    if (jobId) {
      params.push(jobId);
      wheres.push(`jri.job_id = $${params.length}`);
    }
    if (viewerUserId) {
      params.push(viewerUserId);
      wheres.push(jobAccessPredicate("j", `$${params.length}`));
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
    const joinSql = viewerUserId ? "JOIN jobs j ON j.id = jri.job_id" : "";
    const res = await query(
      `SELECT jri.job_id, jri.risk_type, jri.risk_score, jri.confidence_band, jri.reason_codes, jri.model_version, jri.generated_at
       FROM job_risk_insights jri
       ${joinSql}
       ${whereSql}
       ORDER BY jri.risk_score DESC, jri.generated_at DESC
       LIMIT 200`,
      params
    );
    return res.rows.map((row: any) => ({
      entity_type: "job",
      entity_id: Number(row.job_id),
      risk_type: String(row.risk_type),
      risk_score: Number(row.risk_score),
      confidence_band: row.confidence_band,
      reason_codes: Array.isArray(row.reason_codes) ? row.reason_codes : [],
      model_version: String(row.model_version || MODEL_VERSION),
      generated_at: row.generated_at ? new Date(row.generated_at).toISOString() : new Date().toISOString(),
      verification: {
        verified: true,
        definition_used: "Job fill-delay risk based on volume/interview/selection/staleness signals (heuristic-v1)",
        timezone_used: ATS_TIMEZONE,
        sample_ids: [Number(row.job_id)].filter(Number.isFinite),
        generated_at: row.generated_at ? new Date(row.generated_at).toISOString() : new Date().toISOString(),
      },
    }));
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") return [];
    throw error;
  }
}

export async function getIntelligenceSummary(opts?: { viewerUserId?: number; includeApplicationRisks?: boolean }) {
  const viewerUserId = opts?.viewerUserId;
  const includeApplicationRisks = opts?.includeApplicationRisks !== false;
  const hasTeam = viewerUserId && includeApplicationRisks ? await hasJobTeamTable() : false;

  let tableMissing = false;
  const countAppRisks = async () => {
    if (!includeApplicationRisks) return { total: 0, high: 0 };
    try {
      const params: unknown[] = viewerUserId ? [viewerUserId] : [];
      const res = await query(
        `SELECT
           COUNT(DISTINCT ari.application_id)::int AS total,
           COUNT(DISTINCT ari.application_id) FILTER (WHERE ari.risk_score >= 75)::int AS high
         FROM application_risk_insights ari
         ${viewerUserId ? `JOIN applications a ON a.id = ari.application_id WHERE ${applicationAccessPredicate("a", "$1", hasTeam)}` : ""}`,
        params
      );
      return { total: Number(res.rows[0]?.total ?? 0), high: Number(res.rows[0]?.high ?? 0) };
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === "42P01") {
        tableMissing = true;
        return { total: 0, high: 0 };
      }
      throw error;
    }
  };

  const countJobRisks = async () => {
    try {
      const params: unknown[] = viewerUserId ? [viewerUserId] : [];
      const res = await query(
        `SELECT
           COUNT(DISTINCT jri.job_id)::int AS total,
           COUNT(DISTINCT jri.job_id) FILTER (WHERE jri.risk_score >= 75)::int AS high
         FROM job_risk_insights jri
         ${viewerUserId ? `JOIN jobs j ON j.id = jri.job_id WHERE ${jobAccessPredicate("j", "$1")}` : ""}`,
        params
      );
      return { total: Number(res.rows[0]?.total ?? 0), high: Number(res.rows[0]?.high ?? 0) };
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === "42P01") {
        tableMissing = true;
        return { total: 0, high: 0 };
      }
      throw error;
    }
  };

  const [appRisks, jobRisks, appCounts, jobCounts] = await Promise.all([
    includeApplicationRisks ? getApplicationRisks(undefined, viewerUserId) : Promise.resolve([]),
    getJobRisks(undefined, viewerUserId),
    countAppRisks(),
    countJobRisks(),
  ]);
  const topApplication = appRisks.slice(0, 10);
  const topJob = jobRisks.slice(0, 10);
  return {
    verification: {
      verified: !tableMissing,
      definition_used: "Distinct scoped entities with persisted risk insights (application_risk_insights/job_risk_insights)",
      timezone_used: ATS_TIMEZONE,
      sample_ids: topApplication.slice(0, 5).map((item) => item.entity_id),
      generated_at: new Date().toISOString(),
    },
    totals: {
      application_risks: appCounts.total,
      job_risks: jobCounts.total,
      high_risk_applications: appCounts.high,
      high_risk_jobs: jobCounts.high,
    },
    top_application_risks: topApplication,
    top_job_risks: topJob,
    model_version: MODEL_VERSION,
    generated_at: new Date().toISOString(),
  };
}
