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
import { query } from "@/lib/db";
import { sendCandidateWhatsAppTemplate } from "@/lib/whatsapp/service";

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
  let whatsapp: { attempted: boolean; sent: boolean; error?: string } = { attempted: false, sent: false };
  if ((body as { send_whatsapp?: unknown } | null)?.send_whatsapp === true) {
    whatsapp.attempted = true;
    try {
      const meta = await query(
        `SELECT ai.candidate_id, ai.application_id, ai.expires_at, c.full_name, j.title
         FROM ai_interviews ai
         JOIN candidates c ON c.id = ai.candidate_id
         LEFT JOIN jobs j ON j.id = ai.job_id
         WHERE ai.id = $1 LIMIT 1`,
        [id]
      );
      const row = meta.rows[0] as
        | { candidate_id: number; application_id: number | null; expires_at: string | null; full_name: string; title: string | null }
        | undefined;
      if (row) {
        const expLabel = row.expires_at
          ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }).format(
              new Date(row.expires_at)
            )
          : "soon";
        const waRes = await sendCandidateWhatsAppTemplate({
          candidateId: Number(row.candidate_id),
          applicationId: row.application_id ? Number(row.application_id) : null,
          templateKey: "ai_interview_invite",
          bodyParams: [row.full_name || "Candidate", row.title || "the role", expLabel, String(public_url || "Check your email")],
          actorUserId: auth.access.user_id,
        });
        whatsapp = waRes.ok ? { attempted: true, sent: true } : { attempted: true, sent: false, error: waRes.error };
      }
    } catch (err) {
      whatsapp = { attempted: true, sent: false, error: err instanceof Error ? err.message : "WhatsApp delivery failed" };
    }
  }
  return noStoreJson(
    shouldIncludePublicUrl(body, true) ? { ...rest, public_url, whatsapp } : { ...rest, whatsapp }
  );
}
