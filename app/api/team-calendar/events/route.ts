import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import {
  createTeamCalendarEvent,
  listTeamCalendarEvents,
  TeamCalendarError,
} from "@/lib/teamCalendar";
import { getSharedGoogleCalendarStatus } from "@/lib/services/googleCalendar";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function rateLimit(request: Request, userId: number, scope: string, limit: number) {
  const key = `team-calendar:${scope}:${userId}:${getClientIp(request)}`;
  const check = checkSlidingRateLimit(key, limit, 60_000);
  if (check.allowed) return null;
  return NextResponse.json(
    {
      error: "Too many calendar requests. Please wait a moment and retry.",
      operation_status: "blocked",
    },
    { status: 429, headers: { ...NO_STORE, "Retry-After": String(check.retryAfterSec) } }
  );
}

export async function GET(request: Request) {
  const auth = await requirePermission("team_calendar.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  try {
    const url = new URL(request.url);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const q = url.searchParams.get("q");
    const scope = url.searchParams.get("scope");
    const [events, calStatus] = await Promise.all([
      listTeamCalendarEvents({ from, to, q, scope }, auth.access),
      getSharedGoogleCalendarStatus().catch(() => ({
        configured: false,
        connected: false,
        account_email: null,
        sync_error: null,
      })),
    ]);
    return NextResponse.json(
      {
        events,
        capabilities: {
          can_manage: auth.access.permissions["team_calendar.manage"] === true,
        },
        calendar_status: {
          configured: Boolean(calStatus.configured),
          connected: Boolean(calStatus.connected),
          account_email: calStatus.account_email ?? null,
        },
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    if (error instanceof TeamCalendarError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: NO_STORE });
    }
    console.error("GET /api/team-calendar/events", error);
    return NextResponse.json({ error: "Failed to load team calendar events." }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("team_calendar.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const limited = rateLimit(request, auth.access.user_id, "create", 20);
  if (limited) return limited;

  const traceId = `teamcal-create-${Date.now()}`;
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request payload." }, { status: 400, headers: NO_STORE });
    }
    const event = await createTeamCalendarEvent(auth.access.user_id, body);
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "team_calendar.event_created",
      metadata: {
        event_id: event.id,
        start_at: event.start_at,
        recurrence: event.recurrence,
        attendee_count: event.attendee_emails.length,
        trace_id: traceId,
      },
    });
    return NextResponse.json(
      {
        event,
        operation_status: "success",
        user_message: "Meeting scheduled and invite synced.",
        hint: "Attendees should receive a calendar invite shortly.",
        trace_id: traceId,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    if (error instanceof TeamCalendarError) {
      return NextResponse.json(
        {
          error: error.message,
          operation_status: error.status === 409 ? "blocked" : "error",
          user_message: "Meeting could not be created.",
          hint: error.status === 409 ? "Connect Google Calendar in Settings and retry." : "Check meeting details and attendee emails.",
          trace_id: traceId,
        },
        { status: error.status, headers: NO_STORE }
      );
    }
    console.error("POST /api/team-calendar/events", error);
    return NextResponse.json(
      {
        error: "Failed to create team calendar event.",
        operation_status: "error",
        user_message: "Meeting could not be created.",
        hint: "Check calendar connection in Settings and try again.",
        trace_id: traceId,
      },
      { status: 500, headers: NO_STORE }
    );
  }
}
