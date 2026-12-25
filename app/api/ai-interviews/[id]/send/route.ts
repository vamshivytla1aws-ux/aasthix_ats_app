import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { canAccessAiInterview } from "@/lib/aiInterviews/access";
import { sendAiInterviewInviteEmail } from "@/lib/aiInterviews/inviteEmail";
import {
  checkAiInterviewRateLimit,
  noStoreJson,
  shouldIncludePublicUrl,
} from "@/lib/aiInterviews/security";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const id = parsePositiveInt((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
  const auth = await requirePermission("ai_interviews.create");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!(await canAccessAiInterview(auth.access, id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const limited = checkAiInterviewRateLimit(request, "send", auth.access.user_id, 20, 60_000);
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const result = await sendAiInterviewInviteEmail(id, auth.access.user_id);
  if (!result.ok) {
    if (result.detail) {
      console.error("[ai-interviews] send invite failed", { id, detail: result.detail });
    }
    return noStoreJson(
      { error: result.error, recipient: result.recipient },
      { status: result.status }
    );
  }

  const { public_url, ...rest } = result;
  return noStoreJson(
    shouldIncludePublicUrl(body, true) ? { ...rest, public_url } : rest
  );
}
