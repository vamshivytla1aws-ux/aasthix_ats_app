/**
 * Next.js instrumentation hook — runs once on server startup.
 * Schema changes are managed exclusively by numbered SQL migrations
 * (`scripts/runMigrations.mjs`, e.g. `migrations/0099_ai_interview_coding_questions.sql`).
 */
export async function register() {
  // No runtime DDL at startup.
}
