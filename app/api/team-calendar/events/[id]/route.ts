import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import {
  cancelTeamCalendarEvent,
  TeamCalendarError,
  updateTeamCalendarEvent,
} from "@/lib/teamCalendar";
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

export async function PATCH(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("team_calendar.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const limited = rateLimit(request, auth.access.user_id, "update", 30);
  if (limited) return limited;

  const id = parsePositiveInt(context.params.id);
  if (!id) return NextResponse.json({ error: "Invalid event id." }, { status: 400, headers: NO_STORE });

  const traceId = `teamcal-update-${id}-${Date.now()}`;
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request payload." }, { status: 400, headers: NO_STORE });
    }
    const event = await updateTeamCalendarEvent(auth.access, id, body);
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "team_calendar.event_updated",
      metadata: {
        event_id: event.id,
        start_at: event.start_at,
        recurrence: event.recurrence,
        trace_id: traceId,
      },
    });
    return NextResponse.json(
      {
        event,
        operation_status: "success",
        user_message: "Meeting updated and invite re-synced.",
        hint: "Attendees will receive updated invite details.",
        trace_id: traceId,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    if (error instanceof TeamCalendarError) {
      return NextResponse.json(
        {
          error: error.message,
          operation_status: error.status === 409 || error.status === 403 ? "blocked" : "error",
          user_message: "Meeting could not be updated.",
          hint: "Verify ownership and calendar connection, then retry.",
          trace_id: traceId,
        },
        { status: error.status, headers: NO_STORE }
      );
    }
    console.error("PATCH /api/team-calendar/events/[id]", error);
    return NextResponse.json(
      {
        error: "Failed to update team calendar event.",
        operation_status: "error",
        user_message: "Meeting could not be updated.",
        hint: "Verify calendar scope/connection and retry.",
        trace_id: traceId,
      },
      { status: 500, headers: NO_STORE }
    );
  }
}

export async function DELETE(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("team_calendar.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const limited = rateLimit(request, auth.access.user_id, "cancel", 20);
  if (limited) return limited;

  const id = parsePositiveInt(context.params.id);
  if (!id) return NextResponse.json({ error: "Invalid event id." }, { status: 400, headers: NO_STORE });

  const traceId = `teamcal-cancel-${id}-${Date.now()}`;
  try {
    const event = await cancelTeamCalendarEvent(auth.access, id);
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "team_calendar.event_cancelled",
      metadata: { event_id: event.id, trace_id: traceId },
    });
    return NextResponse.json(
      {
        ok: true,
        event,
        operation_status: "success",
        user_message: "Meeting cancelled and attendees notified.",
        trace_id: traceId,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    if (error instanceof TeamCalendarError) {
      return NextResponse.json(
        {
          error: error.message,
          operation_status: error.status === 409 || error.status === 403 ? "blocked" : "error",
          user_message: "Meeting cancellation failed.",
          hint: "Check organizer permissions and calendar connectivity.",
          trace_id: traceId,
        },
        { status: error.status, headers: NO_STORE }
      );
    }
    console.error("DELETE /api/team-calendar/events/[id]", error);
    return NextResponse.json(
      {
        error: "Failed to cancel team calendar event.",
        operation_status: "error",
        user_message: "Meeting cancellation failed.",
        hint: "Check organizer permissions and calendar connectivity.",
        trace_id: traceId,
      },
      { status: 500, headers: NO_STORE }
    );
  }
}
