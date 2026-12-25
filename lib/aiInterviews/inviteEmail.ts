import { pool, query } from "@/lib/db";
import { createSecureInterviewToken, hashInterviewToken } from "@/lib/aiInterviews/token";
import { buildPublicUrl } from "@/lib/publicUrl";
import { sendTransactionalEmail } from "@/lib/sendTransactionalEmail";
import { buildCandidateEmailTemplate } from "@/lib/candidateEmailTemplate";
import { getSharedGoogleCalendarStatus, syncInterviewMeeting } from "@/lib/services/googleCalendar";

/** Returns e.g. "3 August 2026 at 9:30 am" in IST */
function fmtIst(value: string | Date) {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

export async function sendAiInterviewInviteEmail(interviewId: number, actorUserId: number) {
  const result = await query(
    `SELECT ai.id, ai.title, ai.duration_minutes, ai.expires_at, ai.status, ai.application_id, ai.adaptive_config_json,
            c.full_name AS candidate_name, c.email AS candidate_email,
            j.title AS job_title, j.company AS job_company, j.location AS job_location
       FROM ai_interviews ai
       JOIN candidates c ON c.id = ai.candidate_id
       JOIN jobs j ON j.id = ai.job_id
      WHERE ai.id = $1`,
    [interviewId]
  );
  if (!result.rowCount) {
    return { ok: false, status: 404, error: "AI interview not found" };
  }
  const row = result.rows[0];
  const adaptiveConfig = row.adaptive_config_json || {};
  const recipient = String(row.candidate_email || "").trim().toLowerCase();
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { ok: false, status: 400, error: "Candidate email is missing or invalid" };
  }
  const token = createSecureInterviewToken();
  const newTokenHash = hashInterviewToken(token);
  const publicUrl = buildPublicUrl(`/ai-interview/${token}`);

  // Persist rotated token inside a row-locked transaction before emailing so a DB error never sends a dead link,
  // and concurrent resends cannot overwrite an active interview or race each other.
  let previousStatus = "";
  let previousTokenHash: string | null = null;
  let previousRevokedAt: string | null = null;
  const lockClient = await pool.connect();
  try {
    await lockClient.query("BEGIN");
    const locked = await lockClient.query(
      `SELECT status, expires_at, secure_token_hash, token_revoked_at FROM ai_interviews WHERE id = $1 FOR UPDATE`,
      [interviewId]
    );
    if (!locked.rowCount) {
      await lockClient.query("ROLLBACK");
      return { ok: false, status: 404, error: "AI interview not found" };
    }
    const lockedRow = locked.rows[0];
    if (
      !["DRAFT", "SCHEDULED", "READY"].includes(String(lockedRow.status)) ||
      new Date(lockedRow.expires_at).getTime() <= Date.now()
    ) {
      await lockClient.query("ROLLBACK");
      return { ok: false, status: 409, error: "Invitations can only be sent for active upcoming DRAFT, SCHEDULED, or READY interviews" };
    }
    previousStatus = String(lockedRow.status);
    previousTokenHash = lockedRow.secure_token_hash ? String(lockedRow.secure_token_hash) : null;
    previousRevokedAt = lockedRow.token_revoked_at ? String(lockedRow.token_revoked_at) : null;
    const rotated = await lockClient.query(
      `UPDATE ai_interviews
          SET status = 'READY', secure_token_hash = $2, token_revoked_at = NULL, updated_at = NOW()
        WHERE id = $1`,
      [interviewId, newTokenHash]
    );
    if (!rotated.rowCount) {
      await lockClient.query("ROLLBACK");
      return { ok: false, status: 409, error: "Could not rotate invitation token" };
    }
    await lockClient.query("COMMIT");
  } catch (error) {
    await lockClient.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    lockClient.release();
  }

  let windowStart = new Date();
  if (adaptiveConfig.windowStart) {
    const parsed = new Date(adaptiveConfig.windowStart);
    if (!isNaN(parsed.getTime())) windowStart = parsed;
  }
  const windowEnd = new Date(row.expires_at);
  const windowLine = `${fmtIst(windowStart)} IST  →  ${fmtIst(windowEnd)} IST`;
  const subject = `AI Interview Invitation: ${row.job_title} – AASTHIX`;

  let deliveredVia: "google_calendar" | "resend" | "smtp" | null = null;
  let deliveryMessageId: string | null = null;
  let lastErrorDetail: string | null = null;

  // Plain-text body used in both delivery paths.
  const plainBody = [
    `Dear ${row.candidate_name},`,
    "",
    `You are invited to complete an AI-powered technical & behavioural interview for the position of ${row.job_title}.`,
    "",
    `Interview duration: ${row.duration_minutes} minutes`,
    `Interview window: ${windowLine}`,
    "",
    `Start your secure AI Interview: ${publicUrl}`,
    "",
    "Important: This link is single-use. Once you submit your answers the link is permanently deactivated.",
    "",
    "Please complete the interview on a laptop or desktop using Chrome or Edge with camera and microphone. Recording and integrity monitoring begin after your consent.",
    "",
    "Our recruiters will reach out to you based on the evaluation.",
    "",
    "Regards,",
    "AASTHIX Talent Team",
  ].join("\n");

  // 1. Primary: Google Calendar — sends the email to the candidate WITHOUT a Meet link.
  //    skipConferencing: true prevents a Google Meet from being attached to the event.
  const gcalStatus = await getSharedGoogleCalendarStatus();
  if (gcalStatus.configured && gcalStatus.connected) {
    try {
      const windowDurationMinutes = Math.max(1, Math.round((windowEnd.getTime() - windowStart.getTime()) / 60000));
      
      const syncResult = await syncInterviewMeeting({
        action: "upsert",
        applicationId: row.application_id ? Number(row.application_id) : undefined,
        title: `AI Interview Window – ${row.job_title}`,
        candidateName: row.candidate_name,
        candidateEmail: recipient,
        interviewDatetime: windowStart.toISOString(),
        internalAttendeeEmails: [],
        durationMinutes: windowDurationMinutes,
        inviteSubject: subject,
        inviteBody: plainBody,
        inviteMode: "scheduled",
        skipConferencing: true,
        isWindowEvent: true,
      });

      if (syncResult.status === "invite_sent" || syncResult.status === "meet_created") {
        deliveredVia = "google_calendar";
        deliveryMessageId = syncResult.external_calendar_event_id;
      } else if (syncResult.error) {
        lastErrorDetail = syncResult.error;
      }
    } catch (e) {
      console.warn("[ai-interviews] Google Calendar delivery failed, trying email fallback:", e);
      lastErrorDetail = e instanceof Error ? e.message : String(e);
    }
  }

  // 2. Fallback: transactional email (Resend / SMTP).
  if (!deliveredVia) {
    const emailTemplate = buildCandidateEmailTemplate({
      candidateName: row.candidate_name,
      paragraphs: [
        `You are invited to complete an AI-powered technical and behavioural interview for the position of ${row.job_title}.`,
        `Interview duration: ${Number(row.duration_minutes)} minutes. Interview window: ${windowLine}.`,
        `Please complete the interview independently on a laptop or desktop with a working camera, microphone, and Chrome or Edge browser. Recording and browser integrity monitoring will begin after your consent.`,
        `Our recruiters will reach out to you based on the evaluation.`,
        `This link is single-use — once you submit the interview it cannot be reopened.`,
      ],
      cta: {
        label: "Start AI Interview →",
        url: publicUrl,
      },
      job: {
        title: row.job_title,
        company: row.job_company || "AASTHIX",
        location: row.job_location,
      },
    });

    const email = await sendTransactionalEmail({
      to: [recipient],
      subject,
      text: emailTemplate.text,
      html: emailTemplate.html,
    });

    if (email.sent) {
      deliveredVia = email.provider;
      deliveryMessageId = email.messageId || null;
    } else {
      lastErrorDetail = email.detail || lastErrorDetail || "Failed to deliver email invitation";
    }
  }

  if (!deliveredVia) {
    // Revert token rotation cleanly if it still holds our hash.
    await query(
      `UPDATE ai_interviews
          SET status = $3, secure_token_hash = $4, token_revoked_at = $5, updated_at = NOW()
        WHERE id = $1 AND secure_token_hash = $2`,
      [interviewId, newTokenHash, previousStatus, previousTokenHash, previousRevokedAt]
    ).catch(() => undefined);
    await query(
      `INSERT INTO ai_interview_audit_events (interview_id, actor_user_id, event_type, metadata_json)
       VALUES ($1, $2, 'INVITATION_SEND_FAILED', $3::jsonb)`,
      [interviewId, actorUserId, JSON.stringify({ recipient, detail: lastErrorDetail || null })]
    );
    return {
      ok: false,
      status: 503,
      error: "Invitation email could not be sent. The shared Google Calendar account must be connected in Settings, or configure Resend / SMTP in Railway environment variables.",
      detail: lastErrorDetail,
      recipient,
    };
  }

  await query(
    `UPDATE ai_interviews SET invitation_sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
    [interviewId]
  );

  await query(
    `INSERT INTO ai_interview_audit_events (interview_id, actor_user_id, event_type, metadata_json)
     VALUES ($1, $2, 'INVITATION_SENT', $3::jsonb)`,
    [interviewId, actorUserId, JSON.stringify({ recipient, provider: deliveredVia, message_id: deliveryMessageId, expires_at: row.expires_at })]
  );

  return {
    ok: true,
    sent: true,
    public_url: publicUrl,
    recipient,
    expires_at: row.expires_at,
    provider: deliveredVia,
    message_id: deliveryMessageId,
  };
}
