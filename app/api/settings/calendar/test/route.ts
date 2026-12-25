import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { testSharedGoogleCalendarConnection } from "@/lib/services/googleCalendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function POST() {
  const gate = await requirePermission("settings.manage");
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: NO_STORE_HEADERS });
  const result = await testSharedGoogleCalendarConnection();
  return NextResponse.json({ health: result }, { status: result.ok ? 200 : 503, headers: NO_STORE_HEADERS });
}
