import crypto from "crypto";
import { NextResponse } from "next/server";
import { getAttendanceSettings, getAttendanceTargetDates, markAbsentForDate } from "@/lib/attendance";
import { runWithCronHeartbeat } from "@/lib/cronHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function validBearer(header: string, secret: string) {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  }

  const authHeader = request.headers.get("authorization") || "";
  if (!validBearer(authHeader, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const settings = await getAttendanceSettings();
    const body = await request.json().catch(() => ({}));
    const { today, yesterday } = getAttendanceTargetDates(settings);
    const targetDate = typeof body?.attendance_date === "string" && body.attendance_date ? body.attendance_date : yesterday;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || targetDate > today) {
      return NextResponse.json({ error: "attendance_date must be a valid non-future YYYY-MM-DD date." }, { status: 400 });
    }
    const result = await runWithCronHeartbeat("attendance-close-day", () =>
      markAbsentForDate(targetDate, null),
    );
    return NextResponse.json(result);
  } catch (error) {
    console.error("POST /api/cron/attendance-close-day", error);
    return NextResponse.json({ error: "Failed to process attendance close-day job." }, { status: 500 });
  }
}
