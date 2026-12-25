import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import {
  aiInterviewSettingsSchema,
  getAiInterviewSettings,
  updateAiInterviewSettings,
} from "@/lib/aiInterviews/settings";
import { noStoreJson } from "@/lib/aiInterviews/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requirePermission("ai_interviews.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const settings = await getAiInterviewSettings();
    return noStoreJson({ settings });
  } catch (error) {
    console.error("GET /api/ai-interviews/settings", error);
    return NextResponse.json({ error: "Failed to load AI interview settings." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requirePermission("ai_interviews.update");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const body = await request.json().catch(() => null);
    const parsed = aiInterviewSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid AI interview settings." },
        { status: 400 },
      );
    }
    const settings = await updateAiInterviewSettings(parsed.data, auth.access.user_id);
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "ai_interview.settings_updated",
      metadata: parsed.data,
    }).catch(() => {});
    return NextResponse.json({
      settings,
      operation_status: "success",
      user_message: "AI interview settings saved.",
    });
  } catch (error: any) {
    if (error?.code === "42P01") {
      return NextResponse.json(
        { error: "Run migration 0120_phase3a_core.sql before saving AI interview settings." },
        { status: 503 },
      );
    }
    console.error("PATCH /api/ai-interviews/settings", error);
    return NextResponse.json({ error: "Failed to update AI interview settings." }, { status: 500 });
  }
}
