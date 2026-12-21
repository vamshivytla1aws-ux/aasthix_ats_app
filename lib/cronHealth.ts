import { query } from "@/lib/db";

export async function recordCronStart(jobName: string): Promise<number | null> {
  try {
    const res = await query(
      `INSERT INTO cron_job_runs (job_name, status, started_at)
       VALUES ($1, 'running', NOW())
       RETURNING id`,
      [jobName],
    );
    return res.rows[0]?.id ? Number(res.rows[0].id) : null;
  } catch (err: any) {
    if (err?.code !== "42P01") {
      console.error("recordCronStart failed", jobName, err);
    }
    return null;
  }
}

export async function recordCronFinish(
  runId: number | null,
  status: "success" | "failed",
  startedAtMs: number,
  summary: Record<string, unknown> = {},
  errorText?: string | null,
): Promise<void> {
  if (!runId) return;
  try {
    const durationMs = Math.max(0, Date.now() - startedAtMs);
    await query(
      `UPDATE cron_job_runs
       SET status = $2,
           finished_at = NOW(),
           duration_ms = $3,
           summary = $4::jsonb,
           error_text = $5
       WHERE id = $1`,
      [runId, status, durationMs, JSON.stringify(summary), errorText ? errorText.slice(0, 1000) : null],
    );
  } catch (err: any) {
    if (err?.code !== "42P01") {
      console.error("recordCronFinish failed", runId, err);
    }
  }
}

export async function runWithCronHeartbeat<T extends Record<string, unknown>>(
  jobName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAtMs = Date.now();
  const runId = await recordCronStart(jobName);
  try {
    const result = await fn();
    await recordCronFinish(runId, "success", startedAtMs, result);
    return result;
  } catch (err) {
    await recordCronFinish(
      runId,
      "failed",
      startedAtMs,
      {},
      err instanceof Error ? err.message : String(err),
    );
    throw err;
  }
}

export type CronJobHeartbeat = {
  job_name: string;
  last_status: string;
  last_started_at: string;
  last_finished_at: string | null;
  last_duration_ms: number | null;
  last_error: string | null;
  last_summary: Record<string, unknown>;
  runs_24h: number;
  failures_24h: number;
};

export async function listCronHeartbeats(): Promise<CronJobHeartbeat[]> {
  try {
    const res = await query(
      `WITH latest AS (
         SELECT DISTINCT ON (job_name)
           job_name, status, started_at, finished_at, duration_ms, error_text, summary
         FROM cron_job_runs
         ORDER BY job_name, started_at DESC, id DESC
       ),
       stats AS (
         SELECT
           job_name,
           COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours')::int AS runs_24h,
           COUNT(*) FILTER (WHERE status = 'failed' AND started_at >= NOW() - INTERVAL '24 hours')::int AS failures_24h
         FROM cron_job_runs
         GROUP BY job_name
       )
       SELECT
         l.job_name,
         l.status AS last_status,
         l.started_at AS last_started_at,
         l.finished_at AS last_finished_at,
         l.duration_ms AS last_duration_ms,
         l.error_text AS last_error,
         l.summary AS last_summary,
         COALESCE(s.runs_24h, 0) AS runs_24h,
         COALESCE(s.failures_24h, 0) AS failures_24h
       FROM latest l
       LEFT JOIN stats s ON s.job_name = l.job_name
       ORDER BY l.job_name ASC`,
      [],
    );
    return (res.rows || []).map((r: any) => ({
      job_name: String(r.job_name),
      last_status: String(r.last_status),
      last_started_at: new Date(String(r.last_started_at)).toISOString(),
      last_finished_at: r.last_finished_at ? new Date(String(r.last_finished_at)).toISOString() : null,
      last_duration_ms: r.last_duration_ms == null ? null : Number(r.last_duration_ms),
      last_error: r.last_error ? String(r.last_error) : null,
      last_summary: r.last_summary && typeof r.last_summary === "object" ? r.last_summary : {},
      runs_24h: Number(r.runs_24h || 0),
      failures_24h: Number(r.failures_24h || 0),
    }));
  } catch (err: any) {
    if (err?.code === "42P01") return [];
    throw err;
  }
}
