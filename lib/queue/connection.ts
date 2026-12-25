import IORedis from "ioredis";

let conn: IORedis | null = null;
let connectionFailed = false;

/**
 * BullMQ requires `maxRetriesPerRequest: null`.
 * In production, skips Redis cleanly when REDIS_URL is unset instead of hitting 127.0.0.1.
 * Uses capped exponential backoff so transient Redis restarts recover automatically.
 */
export function getBullConnection(): IORedis | null {
  if (connectionFailed) return null;
  const rawUrl = process.env.REDIS_URL?.trim();
  if (!rawUrl && process.env.NODE_ENV === "production") {
    console.warn("[queue] REDIS_URL is not set in production; queues disabled.");
    connectionFailed = true;
    return null;
  }
  const url = rawUrl || "redis://127.0.0.1:6379";
  if (!conn) {
    try {
      conn = new IORedis(url, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        lazyConnect: true,
        retryStrategy: (times) => Math.min(Math.max(times, 1) * 500, 15_000),
      });
      conn.on("error", (e) => {
        console.warn("[queue] Redis error (non-fatal):", String(e.message || e));
      });
    } catch (e) {
      console.warn("[queue] Redis init failed:", String(e));
      connectionFailed = true;
      return null;
    }
  }
  return conn;
}

export function isQueueEnabled(): boolean {
  return !connectionFailed;
}
