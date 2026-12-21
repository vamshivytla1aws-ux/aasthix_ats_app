import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/rbac";
import { getSlaSettings, slaSettingsSchema, updateSlaSettings } from "@/lib/slaSettings";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const settings = await getSlaSettings();
    return NextResponse.json({ settings }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("GET /api/admin/sla-settings", err);
    return NextResponse.json({ error: "Failed to load SLA settings." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = await request.json().catch(() => null);
  const parsed = slaSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid SLA settings.", issues: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  try {
    const settings = await updateSlaSettings(parsed.data, auth.access.user_id);
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "admin.sla_settings.updated",
      metadata: parsed.data,
    });
    return NextResponse.json({ settings, ok: true });
  } catch (err: any) {
    if (err?.code === "42P01") {
      return NextResponse.json(
        { error: "SLA settings migration (0121_phase4a_core.sql) has not been applied yet." },
        { status: 503 },
      );
    }
    console.error("PATCH /api/admin/sla-settings", err);
    return NextResponse.json({ error: "Failed to update SLA settings." }, { status: 500 });
  }
}
