import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Phase 0 Quick Safety invariants", () => {
  it("tunes pg.Pool with timeouts, error listener, gated dotenv, and configurable TLS", () => {
    const db = read("lib/db.js");
    expect(db).toContain('process.env.NODE_ENV !== "production"');
    expect(db).toContain("PG_POOL_MAX");
    expect(db).toContain("idleTimeoutMillis:");
    expect(db).toContain("connectionTimeoutMillis:");
    expect(db).toContain("statement_timeout:");
    expect(db).toContain('_pool.on("error"');
    expect(db).toContain("DB_SSL_CA");
  });

  it("uses capped exponential reconnect backoff for Redis instead of retryStrategy: () => null", () => {
    for (const rel of ["lib/queue/connection.ts", "lib/services/cacheService.ts"]) {
      const src = read(rel);
      expect(src).not.toContain("retryStrategy: () => null");
      expect(src).toContain("Math.min(Math.max(times, 1) * 500, 15_000)");
      expect(src).toContain('process.env.NODE_ENV === "production"');
    }
  });

  it("rate limits POST /api/auth/login per IP and per IP+email", () => {
    const login = read("app/api/auth/login/route.ts");
    expect(login).toContain("checkSlidingRateLimit");
    expect(login).toContain("LOGIN_MAX_PER_IP");
    expect(login).toContain("LOGIN_MAX_PER_IP_EMAIL");
    expect(login).toContain("Retry-After");
    expect(login).toContain("status: 429");
  });

  it("checks active user status in validatePat and revokes PATs on deactivateEmployee", () => {
    const pat = read("lib/pat.ts");
    expect(pat).toContain("COALESCE(u.is_active, true) = true");
    expect(pat).toContain("NOT IN ('inactive', 'resigned')");

    const dir = read("lib/hrms/employeeDirectory.ts");
    const deactivateBlock = dir.slice(dir.indexOf("export async function deactivateEmployee"));
    expect(deactivateBlock).toContain("DELETE FROM personal_access_tokens WHERE user_id = $1");
  });

  it("ships GitHub Actions CI running typecheck, guards, lint, unit tests, and build", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("npm ci");
    expect(ci).toContain("npx tsc --noEmit");
    expect(ci).toContain("npm run guard:side-effect-links");
    expect(ci).toContain("npm run guard:missing-imports");
    expect(ci).toContain("npm run lint");
    expect(ci).toContain("npm test");
    expect(ci).toContain("npm run build");
  });
});
