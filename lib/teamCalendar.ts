import { query } from "@/lib/db";
import type { AuthAccess } from "@/lib/rbac";
import { sanitizeHttpUrl } from "@/lib/security";
import { ATS_TIMEZONE, atsIsoDate, kolkataLocalToUtcIso } from "@/lib/timezones";
import {
  syncTeamCalendarMeeting,
  type TeamCalendarRecurrence,
  type TeamCalendarSyncResult,
} from "@/lib/services/googleCalendar";

export type TeamCalendarStatus = "scheduled" | "updated" | "cancelled" | "sync_failed";
export type TeamCalendarScope = "upcoming" | "past" | "cancelled" | "all";

export const MAX_TEAM_CALENDAR_TITLE_LEN = 200;
export const MAX_TEAM_CALENDAR_DESCRIPTION_LEN = 4_000;
export const MAX_TEAM_CALENDAR_ATTENDEES = 50;
export const MIN_TEAM_CALENDAR_DURATION_MIN = 15;
export const MAX_TEAM_CALENDAR_DURATION_MIN = 8 * 60;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export class TeamCalendarError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "TeamCalendarError";
    this.status = status;
  }
}

export type TeamCalendarEvent = {
  id: number;
  title: string;
  description: string | null;
  start_at: string;
  end_at: string;
  timezone: string;
  recurrence: TeamCalendarRecurrence;
  recurrence_until: string | null;
  attendee_user_ids: number[];
  attendee_emails: string[];
  calendar_provider: "google" | null;
  external_calendar_event_id: string | null;
  meet_link: string | null;
  calendar_organizer_email: string | null;
  calendar_last_synced_at: string | null;
  calendar_sync_status: string | null;
  calendar_sync_error: string | null;
  status: TeamCalendarStatus;
  created_by_user_id: number | null;
  created_by_name?: string | null;
  updated_by_user_id: number | null;
  created_at: string;
  updated_at: string;
  can_edit?: boolean;
};

type TeamCalendarPayload = {
  title: string;
  description?: string | null;
  start_at: string;
  end_at: string;
  timezone?: string;
  recurrence?: TeamCalendarRecurrence;
  recurrence_until?: string | null;
  attendee_user_ids?: number[];
  attendee_emails?: string[];
};

export function isElevatedTeamCalendarActor(access: AuthAccess): boolean {
  const role = String(access.role || "").toLowerCase();
  return role === "admin" || role === "workspace_owner" || role === "owner";
}

export function canManageTeamCalendarEvent(
  access: AuthAccess,
  event: Pick<TeamCalendarEvent, "created_by_user_id" | "status">
): boolean {
  if (access.permissions["team_calendar.manage"] !== true) return false;
  if (event.status === "cancelled") return false;
  if (isElevatedTeamCalendarActor(access)) return true;
  return Number(event.created_by_user_id) === Number(access.user_id);
}

export function normalizeDateOnly(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const trimmed = String(value).trim();
  const isoPrefix = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (!isoPrefix) return null;
  const candidate = isoPrefix[1];
  const [y, m, d] = candidate.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return candidate;
}

function validateAndUniqueEmails(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const unique = new Set<string>();
  for (const item of list) {
    const email = String(item || "").trim().toLowerCase();
    if (!email) continue;
    if (email.length > 254 || !EMAIL_RE.test(email)) {
      throw new TeamCalendarError(400, `Invalid attendee email: "${email.slice(0, 80)}"`);
    }
    unique.add(email);
  }
  if (unique.size > MAX_TEAM_CALENDAR_ATTENDEES) {
    throw new TeamCalendarError(
      400,
      `Too many attendees (maximum ${MAX_TEAM_CALENDAR_ATTENDEES} per meeting).`
    );
  }
  return Array.from(unique);
}

function normalizeUserIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out = raw
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);
  return Array.from(new Set(out)).slice(0, MAX_TEAM_CALENDAR_ATTENDEES);
}

function parseRecurrence(value: unknown): TeamCalendarRecurrence {
  const v = String(value || "none").trim().toLowerCase();
  if (v === "daily" || v === "weekly" || v === "monthly") return v;
  if (v === "none" || v === "") return "none";
  throw new TeamCalendarError(400, "Invalid recurrence option.");
}

function assertIsoDateTime(value: unknown, label: string): string {
  const raw = String(value || "").trim();
  const d = new Date(raw);
  if (!raw || Number.isNaN(d.getTime())) {
    throw new TeamCalendarError(400, `${label} must be a valid ISO date-time.`);
  }
  return d.toISOString();
}

function assertValidDuration(startIso: string, endIso: string) {
  const diffMin = (new Date(endIso).getTime() - new Date(startIso).getTime()) / 60_000;
  if (diffMin <= 0) {
    throw new TeamCalendarError(400, "end_at must be after start_at.");
  }
  if (diffMin < MIN_TEAM_CALENDAR_DURATION_MIN) {
    throw new TeamCalendarError(400, `Meeting duration must be at least ${MIN_TEAM_CALENDAR_DURATION_MIN} minutes.`);
  }
  if (diffMin > MAX_TEAM_CALENDAR_DURATION_MIN) {
    throw new TeamCalendarError(400, `Meeting duration cannot exceed ${MAX_TEAM_CALENDAR_DURATION_MIN / 60} hours.`);
  }
}

function assertTitleAndDescription(titleRaw: unknown, descriptionRaw: unknown) {
  const title = String(titleRaw || "").trim();
  if (!title) throw new TeamCalendarError(400, "Meeting title is required.");
  if (title.length > MAX_TEAM_CALENDAR_TITLE_LEN) {
    throw new TeamCalendarError(400, `Meeting title must be ${MAX_TEAM_CALENDAR_TITLE_LEN} characters or fewer.`);
  }
  const description = descriptionRaw == null || descriptionRaw === "" ? null : String(descriptionRaw).trim();
  if (description && description.length > MAX_TEAM_CALENDAR_DESCRIPTION_LEN) {
    throw new TeamCalendarError(
      400,
      `Meeting notes must be ${MAX_TEAM_CALENDAR_DESCRIPTION_LEN} characters or fewer.`
    );
  }
  return { title, description };
}

function assertRecurrenceUntil(recurrence: TeamCalendarRecurrence, rawUntil: unknown, startIso: string): string | null {
  if (recurrence === "none") return null;
  const normalized = normalizeDateOnly(rawUntil);
  if (!normalized) {
    throw new TeamCalendarError(400, "A valid recurrence end date (YYYY-MM-DD) is required for recurring meetings.");
  }
  const startDateIst = atsIsoDate(new Date(startIso));
  if (normalized < startDateIst) {
    throw new TeamCalendarError(400, "Repeat-until date cannot be earlier than the meeting start date.");
  }
  return normalized;
}

function sanitizeEventRow(row: Record<string, unknown>, access?: AuthAccess): TeamCalendarEvent {
  const event: TeamCalendarEvent = {
    id: Number(row.id),
    title: String(row.title || ""),
    description: row.description == null ? null : String(row.description),
    start_at: row.start_at instanceof Date ? row.start_at.toISOString() : String(row.start_at),
    end_at: row.end_at instanceof Date ? row.end_at.toISOString() : String(row.end_at),
    timezone: String(row.timezone || ATS_TIMEZONE),
    recurrence: (row.recurrence as TeamCalendarRecurrence) || "none",
    recurrence_until: normalizeDateOnly(row.recurrence_until),
    attendee_user_ids: Array.isArray(row.attendee_user_ids) ? row.attendee_user_ids.map(Number).filter(Number.isFinite) : [],
    attendee_emails: Array.isArray(row.attendee_emails) ? row.attendee_emails.map(String) : [],
    calendar_provider: (row.calendar_provider as "google" | null) ?? null,
    external_calendar_event_id: row.external_calendar_event_id ? String(row.external_calendar_event_id) : null,
    meet_link: sanitizeHttpUrl(row.meet_link),
    calendar_organizer_email: row.calendar_organizer_email ? String(row.calendar_organizer_email) : null,
    calendar_last_synced_at: row.calendar_last_synced_at
      ? (row.calendar_last_synced_at instanceof Date ? row.calendar_last_synced_at.toISOString() : String(row.calendar_last_synced_at))
      : null,
    calendar_sync_status: row.calendar_sync_status ? String(row.calendar_sync_status) : null,
    calendar_sync_error: row.calendar_sync_error ? String(row.calendar_sync_error) : null,
    status: String(row.status || "scheduled") as TeamCalendarStatus,
    created_by_user_id: row.created_by_user_id == null ? null : Number(row.created_by_user_id),
    created_by_name: row.created_by_name ? String(row.created_by_name) : null,
    updated_by_user_id: row.updated_by_user_id == null ? null : Number(row.updated_by_user_id),
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
  if (access) {
    event.can_edit = canManageTeamCalendarEvent(access, event);
  }
  return event;
}

async function resolveAttendeeEmails(userIds: number[], explicitEmails: string[]): Promise<string[]> {
  if (userIds.length === 0) return explicitEmails;
  const rows = await query(
    `
    SELECT email
    FROM users
    WHERE id = ANY($1::bigint[]) AND COALESCE(is_active, TRUE)
      AND (role <> 'employee' OR COALESCE(employment_status, 'active') NOT IN ('inactive', 'resigned'))
    `,
    [userIds]
  );
  const emailsFromUsers = rows.rows
    .map((row: { email?: unknown }) => String(row.email || "").trim().toLowerCase())
    .filter((email: string) => EMAIL_RE.test(email));
  const combined = Array.from(new Set([...explicitEmails, ...emailsFromUsers]));
  if (combined.length > MAX_TEAM_CALENDAR_ATTENDEES) {
    throw new TeamCalendarError(
      400,
      `Too many attendees (maximum ${MAX_TEAM_CALENDAR_ATTENDEES} per meeting).`
    );
  }
  return combined;
}

function toInsertableStatus(sync: TeamCalendarSyncResult): TeamCalendarStatus {
  if (sync.status === "scheduled") return "scheduled";
  if (sync.status === "updated") return "updated";
  if (sync.status === "cancelled") return "cancelled";
  return "sync_failed";
}

function parseFilterBound(raw: string, label: string): { value: string; isDateOnly: boolean } {
  const dateOnly = normalizeDateOnly(raw);
  if (dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    const iso = kolkataLocalToUtcIso(dateOnly, "00:00");
    if (!iso) throw new TeamCalendarError(400, `Invalid ${label} date.`);
    return { value: iso, isDateOnly: true };
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new TeamCalendarError(400, `Invalid ${label} date/time filter.`);
  }
  return { value: d.toISOString(), isDateOnly: false };
}

export async function listTeamCalendarEvents(
  input: { from?: string | null; to?: string | null; q?: string | null; scope?: string | null },
  access?: AuthAccess
): Promise<TeamCalendarEvent[]> {
  const rawScope = String(input.scope || "").trim().toLowerCase();
  const hasExplicitRange = Boolean(input.from || input.to);
  const scope: TeamCalendarScope =
    rawScope === "upcoming" || rawScope === "past" || rawScope === "cancelled" || rawScope === "all"
      ? rawScope
      : hasExplicitRange
        ? "all"
        : "upcoming";

  const where: string[] = [];
  const params: unknown[] = [];

  if (scope === "cancelled") {
    where.push(`e.status = 'cancelled'`);
  } else if (scope === "upcoming") {
    where.push(`e.status <> 'cancelled'`);
    where.push(`(e.end_at >= NOW() OR (e.recurrence <> 'none' AND (e.recurrence_until IS NULL OR e.recurrence_until >= CURRENT_DATE)))`);
  } else if (scope === "past") {
    where.push(`e.status <> 'cancelled'`);
    where.push(`e.end_at < NOW()`);
  } else {
    where.push(`e.status <> 'cancelled'`);
  }

  if (input.from) {
    const bound = parseFilterBound(input.from, "from");
    params.push(bound.value);
    where.push(`e.start_at >= $${params.length}::timestamptz`);
  }
  if (input.to) {
    const bound = parseFilterBound(input.to, "to");
    params.push(bound.value);
    where.push(
      bound.isDateOnly
        ? `e.start_at < $${params.length}::timestamptz + INTERVAL '1 day'`
        : `e.start_at <= $${params.length}::timestamptz`
    );
  }
  if (input.q && input.q.trim()) {
    params.push(`%${input.q.trim().slice(0, 120).toLowerCase()}%`);
    where.push(`(LOWER(e.title) LIKE $${params.length} OR LOWER(COALESCE(e.description, '')) LIKE $${params.length})`);
  }

  const orderDir = scope === "past" || scope === "cancelled" ? "DESC" : "ASC";

  const rows = await query(
    `
    SELECT
      e.id, e.title, e.description, e.start_at, e.end_at, e.timezone, e.recurrence, e.recurrence_until,
      e.attendee_user_ids, e.attendee_emails, e.calendar_provider, e.external_calendar_event_id, e.meet_link,
      e.calendar_organizer_email, e.calendar_last_synced_at, e.calendar_sync_status, e.calendar_sync_error,
      e.status, e.created_by_user_id, e.updated_by_user_id, e.created_at, e.updated_at,
      u.full_name AS created_by_name
    FROM team_calendar_events e
    LEFT JOIN users u ON u.id = e.created_by_user_id
    WHERE ${where.join(" AND ")}
    ORDER BY e.start_at ${orderDir}
    LIMIT 500
    `,
    params
  );
  return rows.rows.map((row: Record<string, unknown>) => sanitizeEventRow(row, access));
}

export async function listTeamCalendarAttendees(): Promise<Array<{ id: number; full_name: string; email: string }>> {
  const res = await query(
    `
    SELECT id, full_name, email
    FROM users
    WHERE COALESCE(is_active, TRUE) = TRUE
      AND email IS NOT NULL
      AND TRIM(email) <> ''
      AND (role <> 'employee' OR COALESCE(employment_status, 'active') NOT IN ('inactive', 'resigned'))
    ORDER BY LOWER(COALESCE(full_name, email)) ASC, id ASC
    LIMIT 250
    `,
    []
  );
  return res.rows.map((row: { id: unknown; full_name?: unknown; email?: unknown }) => ({
    id: Number(row.id),
    full_name: String(row.full_name || row.email || "Team member"),
    email: String(row.email || "").trim().toLowerCase(),
  }));
}

export async function createTeamCalendarEvent(actorUserId: number, payload: TeamCalendarPayload) {
  const { title, description } = assertTitleAndDescription(payload.title, payload.description);
  const startAt = assertIsoDateTime(payload.start_at, "start_at");
  const endAt = assertIsoDateTime(payload.end_at, "end_at");
  assertValidDuration(startAt, endAt);

  const recurrence = parseRecurrence(payload.recurrence);
  const recurrenceUntil = assertRecurrenceUntil(recurrence, payload.recurrence_until, startAt);

  const attendeeUserIds = normalizeUserIds(payload.attendee_user_ids);
  const explicitEmails = validateAndUniqueEmails(payload.attendee_emails || []);
  const attendeeEmails = await resolveAttendeeEmails(attendeeUserIds, explicitEmails);
  if (attendeeEmails.length === 0) {
    throw new TeamCalendarError(400, "At least one valid attendee email is required.");
  }

  const sync = await syncTeamCalendarMeeting({
    action: "upsert",
    title,
    description,
    startAt,
    endAt,
    attendeeEmails,
    recurrence,
    recurrenceUntil,
  });
  if (sync.status === "google_not_connected" || sync.status === "sync_failed") {
    throw new TeamCalendarError(
      sync.status === "google_not_connected" ? 409 : 502,
      sync.error || "Calendar invite failed; reconnect shared Google account or fix scopes."
    );
  }

  const safeMeetLink = sanitizeHttpUrl(sync.meet_link);
  const inserted = await query(
    `
    INSERT INTO team_calendar_events (
      title, description, start_at, end_at, timezone, recurrence, recurrence_until,
      attendee_user_ids, attendee_emails, calendar_provider, external_calendar_event_id, meet_link,
      calendar_organizer_email, calendar_last_synced_at, calendar_sync_status, calendar_sync_error, status,
      created_by_user_id, updated_by_user_id
    )
    VALUES (
      $1, $2, $3::timestamptz, $4::timestamptz, $5, $6, $7::date,
      $8::jsonb, $9::jsonb, $10, $11, $12, $13, $14::timestamptz, $15, $16, $17, $18, $19
    )
    RETURNING
      id, title, description, start_at, end_at, timezone, recurrence, recurrence_until,
      attendee_user_ids, attendee_emails, calendar_provider, external_calendar_event_id, meet_link,
      calendar_organizer_email, calendar_last_synced_at, calendar_sync_status, calendar_sync_error,
      status, created_by_user_id, updated_by_user_id, created_at, updated_at
    `,
    [
      title,
      description,
      startAt,
      endAt,
      ATS_TIMEZONE,
      recurrence,
      recurrenceUntil,
      JSON.stringify(attendeeUserIds),
      JSON.stringify(attendeeEmails),
      "google",
      sync.external_calendar_event_id,
      safeMeetLink,
      sync.organizer_email,
      sync.synced_at,
      sync.status,
      sync.error,
      toInsertableStatus(sync),
      actorUserId,
      actorUserId,
    ]
  );
  return sanitizeEventRow(inserted.rows[0] as Record<string, unknown>);
}

export async function updateTeamCalendarEvent(
  access: AuthAccess,
  id: number,
  payload: Partial<TeamCalendarPayload>
) {
  const currentResult = await query(
    `
    SELECT
      id, title, description, start_at, end_at, timezone, recurrence, recurrence_until,
      attendee_user_ids, attendee_emails, calendar_provider, external_calendar_event_id, meet_link,
      calendar_organizer_email, calendar_last_synced_at, calendar_sync_status, calendar_sync_error,
      status, created_by_user_id, updated_by_user_id, created_at, updated_at
    FROM team_calendar_events
    WHERE id = $1
    `,
    [id]
  );
  if (!currentResult.rowCount) {
    throw new TeamCalendarError(404, "Event not found.");
  }
  const current = sanitizeEventRow(currentResult.rows[0] as Record<string, unknown>);
  if (current.status === "cancelled") {
    throw new TeamCalendarError(409, "Cancelled meetings cannot be edited.");
  }
  if (!canManageTeamCalendarEvent(access, current)) {
    throw new TeamCalendarError(403, "Only the meeting creator, an admin, or workspace owner can edit this meeting.");
  }

  const { title, description } = assertTitleAndDescription(
    payload.title !== undefined ? payload.title : current.title,
    payload.description !== undefined ? payload.description : current.description
  );
  const startAt = payload.start_at ? assertIsoDateTime(payload.start_at, "start_at") : current.start_at;
  const endAt = payload.end_at ? assertIsoDateTime(payload.end_at, "end_at") : current.end_at;
  assertValidDuration(startAt, endAt);

  const recurrence = payload.recurrence !== undefined ? parseRecurrence(payload.recurrence) : current.recurrence;
  const recurrenceUntilRaw = payload.recurrence_until !== undefined ? payload.recurrence_until : current.recurrence_until;
  const recurrenceUntil = assertRecurrenceUntil(recurrence, recurrenceUntilRaw, startAt);

  const attendeeUserIds = payload.attendee_user_ids !== undefined
    ? normalizeUserIds(payload.attendee_user_ids)
    : normalizeUserIds(current.attendee_user_ids);
  const explicitEmails = payload.attendee_emails !== undefined
    ? validateAndUniqueEmails(payload.attendee_emails)
    : validateAndUniqueEmails(current.attendee_emails);
  const attendeeEmails = await resolveAttendeeEmails(attendeeUserIds, explicitEmails);
  if (attendeeEmails.length === 0) {
    throw new TeamCalendarError(400, "At least one valid attendee email is required.");
  }

  const sync = await syncTeamCalendarMeeting({
    action: "upsert",
    title,
    description,
    startAt,
    endAt,
    attendeeEmails,
    existingEventId: current.external_calendar_event_id,
    existingMeetLink: current.meet_link,
    recurrence,
    recurrenceUntil,
  });
  if (sync.status === "google_not_connected" || sync.status === "sync_failed") {
    throw new TeamCalendarError(
      sync.status === "google_not_connected" ? 409 : 502,
      sync.error || "Calendar invite failed; reconnect shared Google account or fix scopes."
    );
  }

  const safeMeetLink = sanitizeHttpUrl(sync.meet_link);
  const updated = await query(
    `
    UPDATE team_calendar_events
    SET
      title = $2,
      description = $3,
      start_at = $4::timestamptz,
      end_at = $5::timestamptz,
      timezone = $6,
      recurrence = $7,
      recurrence_until = $8::date,
      attendee_user_ids = $9::jsonb,
      attendee_emails = $10::jsonb,
      calendar_provider = $11,
      external_calendar_event_id = $12,
      meet_link = $13,
      calendar_organizer_email = $14,
      calendar_last_synced_at = $15::timestamptz,
      calendar_sync_status = $16,
      calendar_sync_error = $17,
      status = $18,
      updated_by_user_id = $19,
      updated_at = NOW()
    WHERE id = $1 AND status <> 'cancelled'
    RETURNING
      id, title, description, start_at, end_at, timezone, recurrence, recurrence_until,
      attendee_user_ids, attendee_emails, calendar_provider, external_calendar_event_id, meet_link,
      calendar_organizer_email, calendar_last_synced_at, calendar_sync_status, calendar_sync_error,
      status, created_by_user_id, updated_by_user_id, created_at, updated_at
    `,
    [
      id,
      title,
      description,
      startAt,
      endAt,
      current.timezone || ATS_TIMEZONE,
      recurrence,
      recurrenceUntil,
      JSON.stringify(attendeeUserIds),
      JSON.stringify(attendeeEmails),
      "google",
      sync.external_calendar_event_id,
      safeMeetLink,
      sync.organizer_email,
      sync.synced_at,
      sync.status,
      sync.error,
      toInsertableStatus(sync),
      access.user_id,
    ]
  );
  if (!updated.rowCount) {
    throw new TeamCalendarError(409, "Meeting was cancelled while updating.");
  }
  return sanitizeEventRow(updated.rows[0] as Record<string, unknown>, access);
}

export async function cancelTeamCalendarEvent(access: AuthAccess, id: number) {
  const currentResult = await query(
    `SELECT * FROM team_calendar_events WHERE id = $1`,
    [id]
  );
  if (!currentResult.rowCount) {
    throw new TeamCalendarError(404, "Event not found.");
  }
  const current = sanitizeEventRow(currentResult.rows[0] as Record<string, unknown>);
  if (current.status === "cancelled") {
    throw new TeamCalendarError(409, "Meeting is already cancelled.");
  }
  if (!canManageTeamCalendarEvent(access, current)) {
    throw new TeamCalendarError(403, "Only the meeting creator, an admin, or workspace owner can cancel this meeting.");
  }

  const sync = await syncTeamCalendarMeeting({
    action: "cancel",
    title: current.title,
    description: current.description,
    startAt: current.start_at,
    endAt: current.end_at,
    attendeeEmails: validateAndUniqueEmails(current.attendee_emails),
    existingEventId: current.external_calendar_event_id,
    existingMeetLink: current.meet_link,
    recurrence: current.recurrence,
    recurrenceUntil: current.recurrence_until,
  });

  if (sync.status === "google_not_connected" || sync.status === "sync_failed") {
    throw new TeamCalendarError(
      sync.status === "google_not_connected" ? 409 : 502,
      sync.error || "Calendar cancellation failed; reconnect shared Google account or fix scopes."
    );
  }

  const updated = await query(
    `
    UPDATE team_calendar_events
    SET
      status = 'cancelled',
      meet_link = $2,
      external_calendar_event_id = $3,
      calendar_organizer_email = $4,
      calendar_last_synced_at = $5::timestamptz,
      calendar_sync_status = $6,
      calendar_sync_error = $7,
      updated_by_user_id = $8,
      updated_at = NOW()
    WHERE id = $1 AND status <> 'cancelled'
    RETURNING *
    `,
    [
      id,
      sanitizeHttpUrl(sync.meet_link),
      sync.external_calendar_event_id,
      sync.organizer_email,
      sync.synced_at,
      sync.status,
      sync.error,
      access.user_id,
    ]
  );
  if (!updated.rowCount) {
    throw new TeamCalendarError(409, "Meeting was already cancelled.");
  }
  return sanitizeEventRow(updated.rows[0] as Record<string, unknown>, access);
}
