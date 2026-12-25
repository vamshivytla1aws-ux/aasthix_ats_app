import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { listTeamCalendarAttendees } from "@/lib/teamCalendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET() {
  const auth = await requirePermission("team_calendar.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  try {
    const attendees = await listTeamCalendarAttendees();
    return NextResponse.json({ attendees }, { headers: NO_STORE });
  } catch (error) {
    console.error("GET /api/team-calendar/attendees", error);
    return NextResponse.json({ error: "Failed to load team members." }, { status: 500, headers: NO_STORE });
  }
}
