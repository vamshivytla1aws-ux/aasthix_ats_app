import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { hashOpaqueToken } from "@/lib/portalToken";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { syncInterviewMeeting } from "@/lib/services/googleCalendar";
import { writeAuditLog } from "@/lib/auditLog";
import { parseInterviewAttendeeEmails } from "@/lib/applicationLifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseSafeIso(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const dt = new Date(raw.trim());
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

export async function GET(request: Request, { params }: { params: { token: string } }) {
  const ip = getClientIp(request);
  const rl = checkSlidingRateLimit(`schedule:get:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please try again shortly." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }
  const raw = params.token || "";
  if (raw.length < 16 || raw.length > 200) {
    return NextResponse.json({ error: "Invalid booking link." }, { status: 404, headers: NO_STORE_HEADERS });
  }
  const hash = hashOpaqueToken(raw);
  try {
    const res = await query(
      `SELECT l.id, l.duration_minutes, l.slot_options, l.status, l.booked_slot_at, l.expires_at,
              c.full_name AS candidate_name, j.title AS job_title, j.company AS job_company
       FROM interview_booking_links l
       JOIN applications a ON a.id = l.application_id
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       WHERE l.token_hash = $1
       LIMIT 1`,
      [hash],
    );
    const row = res.rows[0];
    if (!row) return NextResponse.json({ error: "Booking link not found." }, { status: 404, headers: NO_STORE_HEADERS });
    const expired = new Date(String(row.expires_at)).getTime() <= Date.now();
    const effectiveStatus = expired && row.status === "open" ? "expired" : String(row.status);
    const slots = effectiveStatus === "open" && Array.isArray(row.slot_options)
      ? row.slot_options.filter((s: unknown) => {
          const iso = parseSafeIso(s);
          return iso !== null && Date.parse(iso) > Date.now();
        })
      : [];
    return NextResponse.json(
      {
        candidate_first_name: String(row.candidate_name || "").split(/\s+/)[0] || "Candidate",
        job_title: row.job_title,
        job_company: row.job_company,
        duration_minutes: row.duration_minutes,
        slots,
        status: effectiveStatus,
        booked_slot_at: row.booked_slot_at,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error("GET /api/schedule/[token]", err);
    return NextResponse.json({ error: "Failed to load schedule." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request, { params }: { params: { token: string } }) {
  const ip = getClientIp(request);
  const rl = checkSlidingRateLimit(`schedule:post:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many booking attempts. Please try again shortly." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }
  const raw = params.token || "";
  if (raw.length < 16 || raw.length > 200) {
    return NextResponse.json({ error: "Invalid booking link." }, { status: 404, headers: NO_STORE_HEADERS });
  }
  const body = (await request.json().catch(() => null)) as { slot?: unknown; email?: unknown } | null;
  const chosenIso = parseSafeIso(body?.slot);
  if (!chosenIso) {
    return NextResponse.json({ error: "Select a valid time slot." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const rawEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (rawEmail && (rawEmail.length > 254 || !EMAIL_RE.test(rawEmail))) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const hash = hashOpaqueToken(raw);
  const client = await pool.connect();
  let bookedInfo: {
    linkId: number;
    applicationId: number;
    durationMinutes: number;
    createdByUserId: number | null;
    assignedRecruiterId: number | null;
    candidateName: string;
    candidateEmail: string | null;
    jobTitle: string;
    externalEventId: string | null;
    meetLink: string | null;
    attendeeEmails: string[];
  } | null = null;

  try {
    await client.query("BEGIN");
    const locked = await client.query(
      `SELECT l.id, l.application_id, l.duration_minutes, l.slot_options, l.status, l.expires_at, l.created_by_user_id,
              a.stage, a.assigned_recruiter_user_id, a.external_calendar_event_id, a.meet_link, a.interview_attendee_emails,
              c.full_name AS candidate_name, c.email AS candidate_email, j.title AS job_title
       FROM interview_booking_links l
       JOIN applications a ON a.id = l.application_id
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       WHERE l.token_hash = $1
       FOR UPDATE`,
      [hash],
    );
    const link = locked.rows[0] as Record<string, unknown> | undefined;
    if (!link) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Booking link not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (link.status !== "open" || new Date(String(link.expires_at)).getTime() <= Date.now()) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This booking link is no longer open." }, { status: 409, headers: NO_STORE_HEADERS });
    }
    if (String(link.stage || "") !== "Interview") {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "This interview is no longer active for scheduling." },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }
    const allowedSlots: string[] = Array.isArray(link.slot_options)
      ? (link.slot_options as unknown[]).map((s) => parseSafeIso(s)).filter((x): x is string => Boolean(x))
      : [];
    if (!allowedSlots.includes(chosenIso)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Selected slot is not available." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (Date.parse(chosenIso) <= Date.now()) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Selected time slot has already passed." }, { status: 400, headers: NO_STORE_HEADERS });
    }

    await client.query(
      `UPDATE interview_booking_links
       SET status = 'booked', booked_slot_at = $2::timestamptz, booked_by_email = $3
       WHERE id = $1 AND status = 'open'`,
      [link.id, chosenIso, rawEmail || null],
    );
    // Cancel any sibling open links for the same application.
    await client.query(
      `UPDATE interview_booking_links
       SET status = 'cancelled'
       WHERE application_id = $1 AND id <> $2 AND status = 'open'`,
      [link.application_id, link.id],
    );
    await client.query(
      `UPDATE applications
       SET interview_scheduled = TRUE,
           interview_datetime = $2::timestamptz,
           interview_substatus = 'scheduled',
           interview_no_show = FALSE,
           interview_cancel_reason = NULL,
           interview_completed_at = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [link.application_id, chosenIso],
    );
    await client.query("COMMIT");

    bookedInfo = {
      linkId: Number(link.id),
      applicationId: Number(link.application_id),
      durationMinutes: Number(link.duration_minutes || 45),
      createdByUserId: link.created_by_user_id != null ? Number(link.created_by_user_id) : null,
      assignedRecruiterId: link.assigned_recruiter_user_id != null ? Number(link.assigned_recruiter_user_id) : null,
      candidateName: String(link.candidate_name || "Candidate"),
      candidateEmail: typeof link.candidate_email === "string" ? link.candidate_email : null,
      jobTitle: String(link.job_title || "Interview"),
      externalEventId: typeof link.external_calendar_event_id === "string" ? link.external_calendar_event_id : null,
      meetLink: typeof link.meet_link === "string" ? link.meet_link : null,
      attendeeEmails: parseInterviewAttendeeEmails(link.interview_attendee_emails),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("POST /api/schedule/[token]", err);
    return NextResponse.json({ error: "Failed to book slot." }, { status: 500, headers: NO_STORE_HEADERS });
  } finally {
    client.release();
  }

  let meetLink: string | null = bookedInfo.meetLink;
  // Best-effort Google Calendar sync + recruiter alert + audit log.
  try {
    const syncResult = await syncInterviewMeeting({
      action: "upsert",
      applicationId: bookedInfo.applicationId,
      title: bookedInfo.jobTitle,
      candidateName: bookedInfo.candidateName,
      candidateEmail: bookedInfo.candidateEmail,
      interviewDatetime: chosenIso,
      internalAttendeeEmails: bookedInfo.attendeeEmails,
      existingEventId: bookedInfo.externalEventId,
      existingMeetLink: bookedInfo.meetLink,
      durationMinutes: bookedInfo.durationMinutes,
      inviteMode: bookedInfo.externalEventId ? "rescheduled" : "scheduled",
      inviteSubject: `Interview confirmed: ${bookedInfo.jobTitle} – ${bookedInfo.candidateName}`,
      inviteBody: `Your interview for the ${bookedInfo.jobTitle} role is confirmed. Please join using the Google Meet link in this calendar invite.`,
    });
    meetLink = syncResult.meet_link || meetLink;
    await query(
      `UPDATE applications
       SET calendar_provider = $2,
           external_calendar_event_id = $3,
           meet_link = $4,
           calendar_organizer_email = $5,
           calendar_last_synced_at = $6::timestamptz,
           calendar_sync_status = $7,
           calendar_sync_error = $8
       WHERE id = $1`,
      [
        bookedInfo.applicationId,
        syncResult.source === "google_calendar" ? "google" : null,
        syncResult.external_calendar_event_id,
        syncResult.meet_link,
        syncResult.organizer_email,
        syncResult.synced_at,
        syncResult.status || null,
        syncResult.error || null,
      ],
    ).catch(() => {});
  } catch (syncErr) {
    console.error("schedule/[token] calendar sync failed", syncErr);
  }

  const notifyUserIds = Array.from(
    new Set([bookedInfo.assignedRecruiterId, bookedInfo.createdByUserId].filter((id): id is number => id != null && id > 0))
  );
  for (const uid of notifyUserIds) {
    await query(
      `INSERT INTO alerts (user_id, application_id, type, message, status, expires_at)
       VALUES ($1, $2, 'upcoming', $3, 'unread', $4::timestamptz + INTERVAL '1 day')
       ON CONFLICT (user_id, application_id, type) DO UPDATE SET
         message = EXCLUDED.message, status = 'unread', read_at = NULL, created_at = NOW(), expires_at = EXCLUDED.expires_at`,
      [uid, bookedInfo.applicationId, `${bookedInfo.candidateName} self-scheduled an interview slot`, chosenIso],
    ).catch(() => {});
  }

  await writeAuditLog({
    actorUserId: bookedInfo.createdByUserId ?? bookedInfo.assignedRecruiterId ?? null,
    action: "interviews.booking_link.booked",
    metadata: { application_id: bookedInfo.applicationId, link_id: bookedInfo.linkId, booked_slot_at: chosenIso },
  }).catch(() => {});

  return NextResponse.json(
    { ok: true, booked_slot_at: chosenIso, meet_link: meetLink },
    { headers: NO_STORE_HEADERS },
  );
}
