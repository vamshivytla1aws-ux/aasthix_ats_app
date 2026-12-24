import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { expireApplicationAlerts, parseInterviewAttendeeEmails } from "@/lib/applicationLifecycle";
import { writeAuditLog } from "@/lib/auditLog";
import { syncInterviewMeeting } from "@/lib/services/googleCalendar";

export const runtime = "nodejs";

export async function DELETE(_request: Request, context: { params: { id: string } }) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const rawId = context.params.id;
    const id = Number(rawId);
    if (!Number.isFinite(id) || id <= 0) {
      return NextResponse.json({ error: "Invalid application id" }, { status: 400 });
    }

    const hasTeam = await hasJobTeamTable();
    const access = applicationAccessPredicate("applications", "$2", hasTeam);
    const accessA = applicationAccessPredicate("a", "$2", hasTeam);

    type DeleteContextRow = {
      id: number;
      candidate_id: number;
      job_id: number;
      stage: string | null;
      interview_datetime: string | null;
      interview_attendee_emails: unknown;
      external_calendar_event_id: string | null;
      meet_link: string | null;
      candidate_full_name: string | null;
      candidate_email: string | null;
      job_title: string | null;
    };

    const loadContext = async (): Promise<DeleteContextRow | null> => {
      try {
        const ctxRes = await query(
          `
          SELECT
            a.id,
            a.candidate_id,
            a.job_id,
            a.stage,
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
          WHERE a.id = $1 AND (${accessA})
          LIMIT 1
          `,
          [id, user.user_id]
        );
        return (ctxRes.rows[0] as DeleteContextRow | undefined) ?? null;
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code !== "42703" && code !== "42P01") throw error;
        return null;
      }
    };

    const contextRow = await loadContext();

    const del = await query(
      `DELETE FROM applications WHERE id = $1 AND (${access}) RETURNING id`,
      [id, user.user_id]
    );

    if (del.rowCount === 0) {
      return NextResponse.json({ error: "Application not found" }, { status: 404 });
    }

    let calendarEventCancelled = false;
    let calendarCancelWarning: string | null = null;
    if (contextRow?.external_calendar_event_id) {
      try {
        const syncResult = await syncInterviewMeeting({
          action: "cancel",
          applicationId: id,
          title: contextRow.job_title || "Interview",
          candidateName: contextRow.candidate_full_name || "Candidate",
          candidateEmail: contextRow.candidate_email || null,
          interviewDatetime: contextRow.interview_datetime,
          internalAttendeeEmails: parseInterviewAttendeeEmails(contextRow.interview_attendee_emails),
          existingEventId: contextRow.external_calendar_event_id,
          existingMeetLink: contextRow.meet_link,
        });
        calendarEventCancelled = syncResult.status === "calendar_event_cancelled";
        if (!calendarEventCancelled && syncResult.error) {
          calendarCancelWarning = syncResult.error;
        }
      } catch (calendarError) {
        console.error("DELETE /api/applications/[id] calendar cancel failed", calendarError);
        calendarCancelWarning = "Failed to cancel linked Google Calendar event";
      }
    }

    await expireApplicationAlerts([id]);

    await writeAuditLog({
      actorUserId: Number(user.user_id),
      action: "application.deleted",
      metadata: {
        application_id: id,
        candidate_id: contextRow?.candidate_id ?? null,
        job_id: contextRow?.job_id ?? null,
        stage: contextRow?.stage ?? null,
        calendar_event_cancelled: calendarEventCancelled,
        calendar_cancel_warning: calendarCancelWarning,
      },
    });

    return NextResponse.json({
      ok: true,
      id,
      calendar_event_cancelled: calendarEventCancelled,
      ...(calendarCancelWarning ? { calendar_cancel_warning: calendarCancelWarning } : {}),
    });
  } catch (e) {
    console.error("DELETE /api/applications/[id]", e);
    return NextResponse.json({ error: "Failed to remove application" }, { status: 500 });
  }
}
