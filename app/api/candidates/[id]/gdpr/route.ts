import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { parseInterviewAttendeeEmails } from "@/lib/applicationLifecycle";
import { syncInterviewMeeting } from "@/lib/services/googleCalendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isMissingTable(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "42P01";
}

async function optionalTableQuery(sql: string, params: unknown[]) {
  try {
    return await query(sql, params);
  } catch (error) {
    if (isMissingTable(error)) return { rows: [], rowCount: 0 };
    throw error;
  }
}

/**
 * GDPR-style data export (JSON) and erasure for a candidate record.
 * Jurisdiction-specific legal review is still required before production use.
 */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("candidates.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const candidateId = parsePositiveInt(params.id);
    if (!candidateId) {
      return NextResponse.json({ error: "Invalid candidate id" }, { status: 400 });
    }

    const cRes = await query(
      `SELECT * FROM candidates WHERE id = $1 AND ${candidateAccessPredicate("candidates", "$2")}`,
      [candidateId, user.user_id]
    );
    if (cRes.rowCount === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const { resume_blob: _blob, ...safeCandidate } = cRes.rows[0] as Record<string, unknown>;
    void _blob;

    const [apps, notes, activities, screeningTests, dispositions] = await Promise.all([
      query(
        `
        SELECT a.*, j.title AS job_title, j.company AS job_company
        FROM applications a
        LEFT JOIN jobs j ON j.id = a.job_id
        WHERE a.candidate_id = $1
        ORDER BY a.id
        `,
        [candidateId]
      ),
      optionalTableQuery(
        `SELECT id, note, created_at FROM candidate_notes WHERE candidate_id = $1 ORDER BY id`,
        [candidateId]
      ),
      optionalTableQuery(
        `SELECT id, type, description, created_at FROM candidate_activity WHERE candidate_id = $1 ORDER BY id`,
        [candidateId]
      ),
      optionalTableQuery(
        `SELECT id, application_id, status, score, submitted_at, created_at FROM screening_tests WHERE candidate_id = $1 ORDER BY id`,
        [candidateId]
      ),
      optionalTableQuery(
        `
        SELECT
          de.id,
          de.entity_id AS application_id,
          dr.label AS reason_label,
          de.notes,
          de.created_at
        FROM disposition_events de
        JOIN disposition_reasons dr ON dr.id = de.disposition_reason_id
        JOIN applications a ON a.id = de.entity_id
        WHERE de.entity_type = 'application'
          AND a.candidate_id = $1
        ORDER BY de.id
        `,
        [candidateId]
      ),
    ]);

    const payload = {
      exported_at: new Date().toISOString(),
      candidate: safeCandidate,
      applications: apps.rows,
      notes: notes.rows,
      activity: activities.rows,
      screening_tests: screeningTests.rows,
      dispositions: dispositions.rows,
    };

    try {
      await query(
        `
        INSERT INTO gdpr_candidate_requests (candidate_id, requested_by_user_id, kind, status, metadata)
        VALUES ($1, $2, 'export', 'completed', $3::jsonb)
        `,
        [candidateId, user.user_id, JSON.stringify({ format: "json" })]
      );
    } catch (e) {
      if (!isMissingTable(e)) throw e;
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "candidates.gdpr.export",
      metadata: { candidate_id: candidateId },
    });

    return NextResponse.json(payload);
  } catch (e) {
    console.error("gdpr GET", e);
    return NextResponse.json({ error: "Export failed" }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("candidates.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const candidateId = parsePositiveInt(params.id);
    if (!candidateId) {
      return NextResponse.json({ error: "Invalid candidate id" }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    if (String(body?.confirm || "") !== "ERASE") {
      return NextResponse.json(
        { error: 'Body must include { "confirm": "ERASE" } to permanently delete PII.' },
        { status: 400 }
      );
    }

    const accessCheck = await query(
      `SELECT id FROM candidates WHERE id = $1 AND ${candidateAccessPredicate("candidates", "$2")} LIMIT 1`,
      [candidateId, user.user_id]
    );
    if (!accessCheck.rowCount) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    let linkedMeetings: Array<{
      id: number;
      interview_datetime: string | null;
      interview_attendee_emails: unknown;
      external_calendar_event_id: string | null;
      meet_link: string | null;
      candidate_full_name: string | null;
      candidate_email: string | null;
      job_title: string | null;
    }> = [];
    try {
      const meetRes = await query(
        `
        SELECT
          a.id,
          a.interview_datetime,
          a.interview_attendee_emails,
          a.external_calendar_event_id,
          a.meet_link,
          c.full_name AS candidate_full_name,
          c.email AS candidate_email,
          j.title AS job_title
        FROM applications a
        LEFT JOIN candidates c ON c.id = a.candidate_id
        LEFT JOIN jobs j ON j.id = a.job_id
        WHERE a.candidate_id = $1
          AND a.external_calendar_event_id IS NOT NULL
        `,
        [candidateId]
      );
      linkedMeetings = meetRes.rows as typeof linkedMeetings;
    } catch {
      linkedMeetings = [];
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SAVEPOINT sp_gdpr_log");
      try {
        await client.query(
          `INSERT INTO gdpr_candidate_requests (candidate_id, requested_by_user_id, kind, status, metadata)
           VALUES ($1, $2, 'erase', 'completed', '{}'::jsonb)`,
          [candidateId, user.user_id]
        );
        await client.query("RELEASE SAVEPOINT sp_gdpr_log");
      } catch {
        await client.query("ROLLBACK TO SAVEPOINT sp_gdpr_log");
      }
      await client.query(`DELETE FROM applications WHERE candidate_id = $1`, [candidateId]);
      const del = await client.query(`DELETE FROM candidates WHERE id = $1 RETURNING id`, [candidateId]);
      if (del.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    let cancelledEvents = 0;
    for (const meeting of linkedMeetings) {
      if (!meeting.external_calendar_event_id) continue;
      try {
        const res = await syncInterviewMeeting({
          action: "cancel",
          applicationId: Number(meeting.id),
          title: meeting.job_title || "Interview",
          candidateName: meeting.candidate_full_name || "Candidate",
          candidateEmail: meeting.candidate_email || null,
          interviewDatetime: meeting.interview_datetime,
          internalAttendeeEmails: parseInterviewAttendeeEmails(meeting.interview_attendee_emails),
          existingEventId: meeting.external_calendar_event_id,
          existingMeetLink: meeting.meet_link,
        });
        if (res.status === "calendar_event_cancelled") cancelledEvents += 1;
      } catch (err) {
        console.error("gdpr POST cancel calendar event failed", err);
      }
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "candidates.gdpr.erase",
      metadata: { candidate_id: candidateId, cancelled_calendar_events: cancelledEvents },
    });

    return NextResponse.json({
      ok: true,
      erased_candidate_id: candidateId,
      cancelled_calendar_events: cancelledEvents,
    });
  } catch (e) {
    console.error("gdpr POST", e);
    return NextResponse.json({ error: "Erasure failed" }, { status: 500 });
  }
}
