import path from "path";
import dotenv from "dotenv";
import cron from "node-cron";
import { Pool } from "pg";
import { buildDbSslConfig } from "./lib/dbSsl.mjs";

dotenv.config({ path: path.join(process.cwd(), ".env.local") });

const { DATABASE_URL } = process.env;

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: buildDbSslConfig(),
});

async function expireAlerts() {
  const started = Date.now();
  const result = await pool.query(`
    UPDATE alerts
    SET status = 'expired'
    WHERE status = 'unread'
      AND expires_at IS NOT NULL
      AND expires_at < NOW()
    RETURNING id
  `);
  const count = result.rowCount || 0;
  console.log(
    JSON.stringify({
      job: "alerts-expiry",
      status: "ok",
      expired: count,
      duration_ms: Date.now() - started,
      at: new Date().toISOString(),
    })
  );
  return count;
}

if (process.argv.includes("--once")) {
  expireAlerts()
    .then(async () => {
      await pool.end().catch(() => {});
      process.exit(0);
    })
    .catch(async (error) => {
      console.error(
        JSON.stringify({
          job: "alerts-expiry",
          status: "error",
          error: error instanceof Error ? error.message : String(error),
          at: new Date().toISOString(),
        })
      );
      await pool.end().catch(() => {});
      process.exit(1);
    });
} else {
  cron.schedule("*/5 * * * *", () => {
    expireAlerts().catch((error) => {
      console.error("[alerts-expiry] failed:", error);
    });
  });
  console.log("[alerts-expiry] cron scheduled every 5m (use --once for single run)");
}
