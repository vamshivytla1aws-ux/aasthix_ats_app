import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { expireApplicationAlerts, parseInterviewAttendeeEmails } from "@/lib/applicationLifecycle";
import { logScreeningAudit } from "@/lib/screeningAudit";
import { recordDispositionEvent, validateDispositionReason } from "@/lib/dispositionAudit";
import { recordStageTransition } from "@/lib/recruitmentIntelligence/stageHistory";
import { syncInterviewMeeting } from "@/lib/services/googleCalendar";

export const runtime = "nodejs";

const STAGES = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] as const;
type Stage = (typeof STAGES)[number];

function isStage(value: unknown): value is Stage {
  return typeof value === "string" && (STAGES as readonly string[]).includes(value);
}

function isSchemaCompatibilityError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "42703" || code === "42P01";
}

type MovedRow = {
  id: number;
  candidate_id: number;
  job_id: number;
  prev_stage: Stage;
  prev_event_id: string | null;
  prev_meet_link: string | null;
  prev_interview_datetime: string | null;
  prev_attendee_emails: unknown;
  candidate_full_name: string | null;
  candidate_email: string | null;
  job_title: string | null;
};

/**
 * POST { application_ids: number[], stage: Stage, disposition_reason_id?: number, stage_change_reason?: string }
 * Guardrails: max 50 rows; Rejected requires disposition_reason_id; transactional batch update clears stale interview fields.
 */
export async function POST(request: Request) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await request.json();
    const raw = Array.isArray(body?.application_ids) ? body.application_ids : [];
    const ids: number[] = Array.from(
      new Set(
        raw
          .map((x: unknown) => Number(x))
          .filter((n: number) => Number.isFinite(n) && n > 0)
      )
    );
    const stage = body?.stage;
    const stage_change_reason =
      typeof body?.stage_change_reason === "string" && body.stage_change_reason.trim()
        ? body.stage_change_reason.trim().slice(0, 2000)
        : null;
    const disposition_reason_id = body?.disposition_reason_id != null ? Number(body.disposition_reason_id) : null;

    if (ids.length === 0) {
      return NextResponse.json({ error: "application_ids must be a non-empty array" }, { status: 400 });
    }
    if (ids.length > 50) {
      return NextResponse.json({ error: "Too many applications (max 50 per bulk stage)" }, { status: 400 });
    }
    if (!isStage(stage)) {
      return NextResponse.json({ error: `stage must be one of: ${STAGES.join(", ")}` }, { status: 400 });
    }

    let validatedRejectReasonId: number | null = null;
    if (stage === "Rejected") {
      const v = await validateDispositionReason(Number(disposition_reason_id), ["reject", "withdraw"]);
      if (!v.ok) {
        return NextResponse.json(
          { error: v.error || "disposition_reason_id is required when moving to Rejected" },
          { status: 400 }
        );
      }
      validatedRejectReasonId = Number(disposition_reason_id);
    }

    const hasTeam = await hasJobTeamTable();
    const access = applicationAccessPredicate("applications", "$2", hasTeam);
    const client = await pool.connect();

    let movedRows: MovedRow[] = [];
    try {
      await client.query("BEGIN");
      await client.query("SAVEPOINT sp_bulk_stage_update");

      try {
        const res = await client.query(
          `
          WITH prev AS (
            SELECT
              id,
              candidate_id,
              job_id,
              stage AS prev_stage,
              current_interview_round_order,
              external_calendar_event_id,
              meet_link,
              interview_datetime,
              interview_attendee_emails
            FROM applications
            WHERE id = ANY($1::bigint[]) AND (${access})
            FOR UPDATE
          ),
          upd AS (
            UPDATE applications a
            SET
              stage = $3::text,
              status = $3::text,
              interview_scheduled = CASE WHEN $3::text <> 'Interview' THEN FALSE ELSE a.interview_scheduled END,
              interview_datetime = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.interview_datetime END,
              interview_reschedule_reason = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.interview_reschedule_reason END,
              interview_cancel_reason = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.interview_cancel_reason END,
              interview_no_show = CASE WHEN $3::text <> 'Interview' THEN FALSE ELSE a.interview_no_show END,
              reminder_sent = CASE WHEN $3::text <> 'Interview' THEN FALSE ELSE a.reminder_sent END,
              interview_substatus = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.interview_substatus END,
              interview_completed_at = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.interview_completed_at END,
              interview_status_note = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.interview_status_note END,
              interview_attendee_emails = CASE WHEN $3::text <> 'Interview' THEN '[]'::jsonb ELSE a.interview_attendee_emails END,
              current_interview_round_id = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.current_interview_round_id END,
              current_interview_round_order = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.current_interview_round_order END,
              interview_round_status = CASE WHEN $3::text <> 'Interview' THEN 'not_started' ELSE a.interview_round_status END,
              external_calendar_event_id = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.external_calendar_event_id END,
              meet_link = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.meet_link END,
              calendar_sync_status = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.calendar_sync_status END,
              calendar_sync_error = CASE WHEN $3::text <> 'Interview' THEN NULL ELSE a.calendar_sync_error END,
              rejected_in_round_order = CASE
                WHEN $3::text = 'Rejected' THEN COALESCE(a.current_interview_round_order, a.rejected_in_round_order)
                ELSE a.rejected_in_round_order
              END,
              selected_after_rounds = CASE
                WHEN $3::text = 'Selected' THEN COALESCE(a.current_interview_round_order, a.selected_after_rounds)
                ELSE a.selected_after_rounds
              END,
              final_outcome = CASE
                WHEN $3::text = 'Selected' THEN 'selected'
                WHEN $3::text = 'Rejected' THEN 'rejected'
                ELSE NULL
              END,
              updated_at = NOW()
            FROM prev
            WHERE a.id = prev.id
            RETURNING
              a.id,
              a.candidate_id,
              a.job_id,
              prev.prev_stage,
              prev.external_calendar_event_id AS prev_event_id,
              prev.meet_link AS prev_meet_link,
              prev.interview_datetime AS prev_interview_datetime,
              prev.interview_attendee_emails AS prev_attendee_emails
          )
          SELECT
            u.*,
            c.full_name AS candidate_full_name,
            c.email AS candidate_email,
            j.title AS job_title
          FROM upd u
          LEFT JOIN candidates c ON c.id = u.candidate_id
          LEFT JOIN jobs j ON j.id = u.job_id
          `,
          [ids, user.user_id, stage]
        );
        await client.query("RELEASE SAVEPOINT sp_bulk_stage_update");
        movedRows = res.rows as MovedRow[];
      } catch (updateErr) {
        await client.query("ROLLBACK TO SAVEPOINT sp_bulk_stage_update");
        if (!isSchemaCompatibilityError(updateErr)) throw updateErr;
        const compat = await client.query(
          `
          WITH prev AS (
            SELECT id, candidate_id, job_id, COALESCE(stage, status, 'Applied') AS prev_stage
            FROM applications
            WHERE id = ANY($1::bigint[]) AND (${access})
            FOR UPDATE
          )
          UPDATE applications a
          SET stage = $3::text,
              status = $3::text,
              updated_at = NOW()
          FROM prev
          WHERE a.id = prev.id
          RETURNING
            a.id,
            a.candidate_id,
            a.job_id,
            prev.prev_stage,
            NULL::text AS prev_event_id,
            NULL::text AS prev_meet_link,
            NULL::timestamptz AS prev_interview_datetime,
            '[]'::jsonb AS prev_attendee_emails,
            NULL::text AS candidate_full_name,
            NULL::text AS candidate_email,
            NULL::text AS job_title
          `,
          [ids, user.user_id, stage]
        );
        movedRows = compat.rows as MovedRow[];
      }

      const movedIds = movedRows.map((r) => Number(r.id));
      const changedRows = movedRows.filter((r) => r.prev_stage !== stage);

      if (stage !== "Interview" && movedIds.length > 0) {
        await client.query("SAVEPOINT sp_bulk_expire_alerts");
        try {
          await expireApplicationAlerts(movedIds, async (text, params) => {
            const r = await client.query(text, params);
            return { rows: r.rows, rowCount: r.rowCount ?? 0 };
          });
          await client.query("RELEASE SAVEPOINT sp_bulk_expire_alerts");
        } catch {
          await client.query("ROLLBACK TO SAVEPOINT sp_bulk_expire_alerts");
        }
      }

      if (changedRows.length > 0) {
        const candIds = changedRows.map((r) => Number(r.candidate_id));
        const appIds = changedRows.map((r) => Number(r.id));
        const messages = changedRows.map(
          (r) => `Pipeline moved from ${r.prev_stage} to ${stage}${stage_change_reason ? ` (${stage_change_reason})` : " (bulk)"}`
        );

        await client.query("SAVEPOINT sp_bulk_candidate_activity");
        try {
          await client.query(
            `
            INSERT INTO candidate_activity (candidate_id, type, description, created_at)
            SELECT t.candidate_id, 'stage_move', t.msg, NOW()
            FROM unnest($1::bigint[], $2::text[]) AS t(candidate_id, msg)
            `,
            [candIds, messages]
          );
          await client.query("RELEASE SAVEPOINT sp_bulk_candidate_activity");
        } catch {
          await client.query("ROLLBACK TO SAVEPOINT sp_bulk_candidate_activity");
        }

        await client.query("SAVEPOINT sp_bulk_timeline");
        try {
          await client.query(
            `
            INSERT INTO activity_timeline (user_id, candidate_id, application_id, event_type, message, metadata)
            SELECT $1::bigint, t.candidate_id, t.application_id, 'stage_move', t.msg, '{"bulk":true}'::jsonb
            FROM unnest($2::bigint[], $3::bigint[], $4::text[]) AS t(candidate_id, application_id, msg)
            `,
            [Number(user.user_id), candIds, appIds, messages]
          );
          await client.query("RELEASE SAVEPOINT sp_bulk_timeline");
        } catch {
          await client.query("ROLLBACK TO SAVEPOINT sp_bulk_timeline");
        }
      }

      await client.query("COMMIT");
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    const updatedSet = new Set(movedRows.map((r) => Number(r.id)));
    const errors: { id: number; error: string }[] = ids
      .filter((id) => !updatedSet.has(id))
      .map((id) => ({ id, error: "not found or forbidden" }));
    const calendarWarnings: { id: number; warning: string }[] = [];

    for (const row of movedRows) {
      const appId = Number(row.id);
      const candId = Number(row.candidate_id);

      if (stage !== "Interview" && row.prev_event_id) {
        try {
          const syncResult = await syncInterviewMeeting({
            action: "cancel",
            applicationId: appId,
            title: row.job_title || "Interview",
            candidateName: row.candidate_full_name || "Candidate",
            candidateEmail: row.candidate_email || null,
            interviewDatetime: row.prev_interview_datetime,
            internalAttendeeEmails: parseInterviewAttendeeEmails(row.prev_attendee_emails),
            existingEventId: row.prev_event_id,
            existingMeetLink: row.prev_meet_link,
          });
          if (syncResult.status !== "calendar_event_cancelled" && syncResult.error) {
            calendarWarnings.push({ id: appId, warning: syncResult.error });
          }
        } catch {
          calendarWarnings.push({ id: appId, warning: "Failed to cancel linked Google Calendar event" });
        }
      }

      try {
        await recordStageTransition({
          applicationId: appId,
          fromStage: row.prev_stage,
          toStage: stage,
          changedByUserId: Number(user.user_id),
          source: "bulk_stage",
        });

        await logScreeningAudit({
          event_type: "stage_override",
          application_id: appId,
          candidate_id: candId,
          created_by_user_id: Number(user.user_id),
          metadata: {
            from_stage: row.prev_stage,
            to_stage: stage,
            reason: stage_change_reason,
            bulk: true,
          },
        });

        if (stage === "Rejected" && validatedRejectReasonId) {
          await recordDispositionEvent({
            userId: Number(user.user_id),
            entityType: "application",
            entityId: appId,
            reasonId: validatedRejectReasonId,
            notes: stage_change_reason,
            metadata: { bulk: true },
          });
        }
      } catch (sideErr) {
        errors.push({ id: appId, error: sideErr instanceof Error ? sideErr.message : "audit failed" });
      }
    }

    return NextResponse.json({
      ok: true,
      updated: movedRows.length,
      errors,
      ...(calendarWarnings.length > 0 ? { calendar_warnings: calendarWarnings } : {}),
    });
  } catch (e) {
    console.error("applications/bulk-stage", e);
    return NextResponse.json({ error: "Bulk stage failed" }, { status: 500 });
  }
}
