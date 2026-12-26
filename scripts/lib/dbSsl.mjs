/**
 * Shared PostgreSQL SSL configuration for standalone Node scripts.
 * Mirrors lib/db.js: validates certificates by default when DB_SSL=true,
 * supports DB_SSL_CA, and allows temporary opt-out via DB_SSL_REJECT_UNAUTHORIZED=false.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function buildDbSslConfig(env = process.env) {
  if (env.DB_SSL !== "true") return false;
  const ca = env.DB_SSL_CA ? env.DB_SSL_CA.replace(/\\n/g, "\n") : undefined;
  const rejectUnauthorized = env.DB_SSL_REJECT_UNAUTHORIZED === "false" ? false : true;
  return ca ? { ca, rejectUnauthorized } : { rejectUnauthorized };
}
