import dotenv from "dotenv";
if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: ".env.local" });
}

import pg from "pg";

const { Pool } = pg;

function positiveIntEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function buildSslConfig() {
  if (process.env.DB_SSL !== "true") return false;
  const ca = process.env.DB_SSL_CA ? process.env.DB_SSL_CA.replace(/\\n/g, "\n") : undefined;
  const rejectUnauthorized =
    process.env.DB_SSL_REJECT_UNAUTHORIZED === "false" ? false : true;
  return ca ? { ca, rejectUnauthorized } : { rejectUnauthorized };
}

/** @type {import("pg").Pool | null} */
let _pool = null;

function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL environment variable is not set");
  }
  if (!_pool) {
    _pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: buildSslConfig(),
      max: positiveIntEnv("PG_POOL_MAX", 20),
      idleTimeoutMillis: positiveIntEnv("PG_IDLE_TIMEOUT_MS", 30_000),
      connectionTimeoutMillis: positiveIntEnv("PG_CONNECTION_TIMEOUT_MS", 5_000),
      statement_timeout: positiveIntEnv("PG_STATEMENT_TIMEOUT_MS", 30_000),
    });
    _pool.on("error", (err) => {
      console.error("[db] idle client error:", err?.message || err);
    });
  }
  return _pool;
}

/** Lazily created so `next build` can load API route modules without DATABASE_URL. */
export const pool = new Proxy(
  {},
  {
    get(_target, prop) {
      const p = getPool();
      const value = Reflect.get(p, prop, p);
      return typeof value === "function" ? value.bind(p) : value;
    },
  }
);

export const query = async (text, params) => {
  const result = await getPool().query(text, params);
  return { ...result, rowCount: result.rowCount ?? 0 };
};
