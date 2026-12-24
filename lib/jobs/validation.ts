import { query } from "@/lib/db";
import { REQUISITION_WORKFLOW_STEPS, type RequisitionWorkflowStep } from "@/lib/requisitionWorkflow";
import { parsePositiveInt } from "@/lib/security";
import { parseInterviewAttendeeEmails } from "@/lib/applicationLifecycle";
import { syncInterviewMeeting } from "@/lib/services/googleCalendar";

export const MAX_OPEN_POSITIONS = 1000;

export function parseJobStatusStrict(
  raw: unknown
): { ok: true; value: RequisitionWorkflowStep } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "status must be a string" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "status cannot be empty" };
  }
  const match = REQUISITION_WORKFLOW_STEPS.find(
    (step) => step.toLowerCase() === trimmed.toLowerCase()
  );
  if (!match) {
    return {
      ok: false,
      error: `Invalid status "${trimmed}". Must be one of: ${REQUISITION_WORKFLOW_STEPS.join(", ")}.`,
    };
  }
  return { ok: true, value: match };
}

export function parseOpenPositionsStrict(
  raw: unknown
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: false, error: `open_positions must be an integer between 1 and ${MAX_OPEN_POSITIONS}` };
  }
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1 || n > MAX_OPEN_POSITIONS) {
    return { ok: false, error: `open_positions must be an integer between 1 and ${MAX_OPEN_POSITIONS}` };
  }
  return { ok: true, value: n };
}

export async function validateAccessibleVendorId(
  vendorIdRaw: unknown,
  actor: { user_id: number; role: string; access_scope: string }
): Promise<{ ok: true; value: number | null } | { ok: false; error: string }> {
  if (vendorIdRaw === null || vendorIdRaw === undefined || vendorIdRaw === "") {
    return { ok: true, value: null };
  }
  const vendorId = parsePositiveInt(vendorIdRaw);
  if (!vendorId) {
    return { ok: false, error: "vendor_id must be a positive integer" };
  }
  const roleLower = String(actor.role || "").toLowerCase();
  const seeAll = roleLower === "workspace_owner" || roleLower === "admin" || roleLower === "owner" || actor.access_scope === "all";
  const res = seeAll
    ? await query(`SELECT id FROM vendors WHERE id = $1 LIMIT 1`, [vendorId])
    : await query(`SELECT id FROM vendors WHERE id = $1 AND created_by_user_id = $2 LIMIT 1`, [
        vendorId,
        actor.user_id,
      ]);
  if (!res.rowCount) {
    return { ok: false, error: "Client/vendor not found or access denied" };
  }
  return { ok: true, value: vendorId };
}

/**
 * Best-effort cancellation of linked Google Calendar / Meet events before cascading job deletion.
 */
export async function cancelGoogleMeetEventsForJobs(jobIds: number[]): Promise<{ cancelled: number; failed: number }> {
  if (jobIds.length === 0) return { cancelled: 0, failed: 0 };
  let rows: Array<{
    application_id: number;
    job_title: string | null;
    candidate_full_name: string | null;
    candidate_email: string | null;
    interview_datetime: string | null;
    interview_attendee_emails: unknown;
    external_calendar_event_id: string | null;
    meet_link: string | null;
  }> = [];

  try {
    const res = await query(
      `
      SELECT
        a.id AS application_id,
        j.title AS job_title,
        c.full_name AS candidate_full_name,
        c.email AS candidate_email,
        a.interview_datetime,
        a.interview_attendee_emails,
        a.external_calendar_event_id,
        a.meet_link
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN candidates c ON c.id = a.candidate_id
      WHERE a.job_id = ANY($1::bigint[])
        AND a.external_calendar_event_id IS NOT NULL
        AND TRIM(a.external_calendar_event_id) <> ''
      `,
      [jobIds]
    );
    rows = res.rows as typeof rows;
  } catch (e: unknown) {
    const code = (e as { code?: string })?.code;
    if (code === "42P01" || code === "42703") return { cancelled: 0, failed: 0 };
    console.warn("cancelGoogleMeetEventsForJobs query failed", e);
    return { cancelled: 0, failed: 0 };
  }

  let cancelled = 0;
  let failed = 0;
  for (const row of rows) {
    if (!row.external_calendar_event_id) continue;
    try {
      const sync = await syncInterviewMeeting({
        action: "cancel",
        applicationId: Number(row.application_id),
        title: row.job_title || "Interview",
        candidateName: row.candidate_full_name || "Candidate",
        candidateEmail: row.candidate_email || null,
        interviewDatetime: row.interview_datetime,
        internalAttendeeEmails: parseInterviewAttendeeEmails(row.interview_attendee_emails),
        existingEventId: row.external_calendar_event_id,
        existingMeetLink: row.meet_link,
      });
      if (sync.status === "calendar_event_cancelled") cancelled += 1;
      else failed += 1;
    } catch (e) {
      failed += 1;
      console.warn("cancelGoogleMeetEventsForJobs cancel failed", { applicationId: row.application_id, e });
    }
  }
  return { cancelled, failed };
}
