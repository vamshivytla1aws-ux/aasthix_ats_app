import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { redisPing } from "@/lib/services/cacheService";
import pkg from "@/package.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  let dbOk = false;
  let dbLatencyMs: number | null = null;
  try {
    const dbStart = Date.now();
    await query("SELECT 1", []);
    dbOk = true;
    dbLatencyMs = Date.now() - dbStart;
  } catch {
    dbOk = false;
  }

  let redisStatus: "ok" | "unavailable" | "unconfigured" = "unconfigured";
  if (process.env.REDIS_URL?.trim()) {
    try {
      const ok = await redisPing();
      redisStatus = ok ? "ok" : "unavailable";
    } catch {
      redisStatus = "unavailable";
    }
  }

  const healthy = dbOk && redisStatus !== "unavailable";
  return NextResponse.json(
    {
      ok: healthy,
      version: pkg.version,
      uptime_seconds: Math.round(process.uptime()),
      latency_ms: Date.now() - started,
      checks: {
        database: { ok: dbOk, latency_ms: dbLatencyMs },
        redis: { status: redisStatus },
      },
      timestamp: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
