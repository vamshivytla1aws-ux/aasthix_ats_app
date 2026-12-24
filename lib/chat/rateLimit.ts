const MAX_BUCKETS = 5_000;
const buckets = new Map<string, number[]>();

export function checkSlidingRateLimit(
  bucketKey: string,
  limit: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (buckets.size > MAX_BUCKETS) {
    for (const [key, stamps] of buckets) {
      if (!stamps.length || now - stamps[stamps.length - 1] > windowMs) {
        buckets.delete(key);
      }
    }
    if (buckets.size > MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest) buckets.delete(oldest);
    }
  }
  const recent = (buckets.get(bucketKey) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= limit) {
    buckets.set(bucketKey, recent);
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 1000)),
    };
  }
  recent.push(now);
  buckets.set(bucketKey, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function getClientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64) || "unknown";
  return (request.headers.get("x-real-ip") || "unknown").trim().slice(0, 64) || "unknown";
}
