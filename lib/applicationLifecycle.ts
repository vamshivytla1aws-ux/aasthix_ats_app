import { query } from "@/lib/db";

type QueryFn = (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number }>;

function isMissingSchemaObject(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "42P01" || code === "42703";
}

export function parseInterviewAttendeeEmails(value: unknown): string[] {
  const rawValues = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\n,;]/g)
      : [];
  return Array.from(
    new Set(
      rawValues
        .map((item) => String(item || "").trim().toLowerCase())
        .filter(Boolean)
        .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item))
    )
  ).slice(0, 25);
}

/**
 * Expire unread alerts across all users for the given application IDs.
 * Non-fatal if the alerts table/columns do not exist on legacy databases.
 */
export async function expireApplicationAlerts(
  applicationIds: number[],
  executor: QueryFn = query
): Promise<void> {
  const ids = Array.from(new Set(applicationIds.map(Number).filter((n) => Number.isFinite(n) && n > 0)));
  if (ids.length === 0) return;
  try {
    await executor(
      `
      UPDATE alerts
      SET status = 'expired'
      WHERE application_id = ANY($1::bigint[])
        AND status = 'unread'
      `,
      [ids]
    );
  } catch (error) {
    if (!isMissingSchemaObject(error)) {
      console.error("expireApplicationAlerts failed", error);
    }
  }
}

/**
 * Notify a newly assigned recruiter about one or more assigned applications in a single batch query.
 * Skips self-assignments (assigneeUserId === actorUserId).
 */
export async function notifyApplicationsAssigned(input: {
  applicationIds: number[];
  assigneeUserId: number | null;
  actorUserId: number;
}): Promise<void> {
  const { assigneeUserId, actorUserId } = input;
  if (!assigneeUserId || !Number.isFinite(assigneeUserId) || assigneeUserId <= 0) return;
  if (Number(assigneeUserId) === Number(actorUserId)) return;

  const ids = Array.from(
    new Set(input.applicationIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))
  );
  if (ids.length === 0) return;

  try {
    await query(
      `
      INSERT INTO alerts (user_id, application_id, type, message, status, created_at, expires_at, read_at)
      SELECT
        $1::bigint,
        a.id,
        'application_assigned',
        'Assigned to you: ' || COALESCE(NULLIF(TRIM(c.full_name), ''), 'Candidate')
          || ' (' || COALESCE(NULLIF(TRIM(j.title), ''), 'Role') || ')',
        'unread',
        NOW(),
        NOW() + INTERVAL '30 days',
        NULL
      FROM applications a
      JOIN candidates c ON c.id = a.candidate_id
      JOIN jobs j ON j.id = a.job_id
      WHERE a.id = ANY($2::bigint[])
      ON CONFLICT (user_id, application_id, type)
      DO UPDATE SET
        message = EXCLUDED.message,
        status = 'unread',
        created_at = NOW(),
        expires_at = EXCLUDED.expires_at,
        read_at = NULL
      `,
      [assigneeUserId, ids]
    );
  } catch (error) {
    if (!isMissingSchemaObject(error)) {
      console.error("notifyApplicationsAssigned failed", error);
    }
  }
}
