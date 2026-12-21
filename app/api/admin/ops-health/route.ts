import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/rbac";
import { query } from "@/lib/db";
import { listCronHeartbeats } from "@/lib/cronHealth";
import { getQueueJobCounts } from "@/lib/queue/queueMonitor";
import { redisPing } from "@/lib/services/cacheService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const dbStart = Date.now();
    await query("SELECT 1", []);
    const dbLatencyMs = Date.now() - dbStart;

    const redisConfigured = Boolean(process.env.REDIS_URL?.trim());
    const [redisOk, queues, cronJobs, emailStats] = await Promise.all([
      redisConfigured ? redisPing().catch(() => false) : Promise.resolve(null),
      redisConfigured ? getQueueJobCounts().catch(() => null) : Promise.resolve(null),
      listCronHeartbeats(),
      query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'sent' AND created_at >= NOW() - INTERVAL '24 hours')::int AS sent_24h,
           COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= NOW() - INTERVAL '24 hours')::int AS failed_24h
         FROM email_delivery_events`,
        [],
      )
        .then((r) => ({
          sent_24h: Number(r.rows[0]?.sent_24h || 0),
          failed_24h: Number(r.rows[0]?.failed_24h || 0),
        }))
        .catch(() => null),
    ]);

    return NextResponse.json(
      {
        database: { ok: true, latency_ms: dbLatencyMs },
        redis: { configured: redisConfigured, ok: redisOk },
        queues,
        email_delivery_24h: emailStats,
        cron_jobs: cronJobs,
        expected_cron_jobs: [
          { job_name: "attendance-close-day", schedule: "Daily", trigger: "POST /api/cron/attendance-close-day" },
          { job_name: "client-renewal-emails", schedule: "Daily (08:00)", trigger: "POST /api/cron/client-renewal-emails" },
          { job_name: "payslips-monthly", schedule: "Per batch", trigger: "POST /api/cron/payslips-monthly" },
          { job_name: "interview-reminders", schedule: "Every 5m", trigger: "scripts/interviewReminders.mjs" },
          { job_name: "alerts-expiry", schedule: "Every 5m", trigger: "scripts/expireAlerts.mjs" },
          { job_name: "screening-jobs", schedule: "Every 15m", trigger: "scripts/screeningJobs.mjs" },
        ],
        checked_at: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    console.error("GET /api/admin/ops-health", err);
    return NextResponse.json({ error: "Failed to load ops health." }, { status: 500 });
  }
}
