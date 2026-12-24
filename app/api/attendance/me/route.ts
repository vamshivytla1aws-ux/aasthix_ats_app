import { NextResponse } from "next/server";
import { getAttendanceRecentForUser, getAttendanceSummary, getTodayAttendanceForUser } from "@/lib/attendance";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const auth = await requirePermission("attendance.view_self");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  try {
    const slim = ["1", "true", "yes"].includes((new URL(request.url).searchParams.get("slim") || "").toLowerCase());
    const { settings, today, record } = await getTodayAttendanceForUser(auth.access.user_id);
    if (slim) {
      return NextResponse.json(
        {
          today,
          settings,
          record,
          active_session: Boolean(record?.first_check_in_at && !record?.last_check_out_at),
        },
        { headers: NO_STORE_HEADERS },
      );
    }
    const [recent_records, summary] = await Promise.all([
      getAttendanceRecentForUser(auth.access.user_id, 14),
      auth.access.permissions["attendance.view_all"] ? getAttendanceSummary(today) : Promise.resolve(undefined),
    ]);
    return NextResponse.json(
      {
        today,
        settings,
        record,
        active_session: Boolean(record?.first_check_in_at && !record?.last_check_out_at),
        recent_records,
        daily_summary: summary,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("GET /api/attendance/me", error);
    return NextResponse.json({ error: "Failed to load your attendance." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
