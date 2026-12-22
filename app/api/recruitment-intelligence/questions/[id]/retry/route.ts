import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canUseBot } from "@/lib/recruitmentIntelligence/report";
import { dispatchRecruitmentQuestion } from "@/lib/recruitmentIntelligence/questionQueue";
import { maybeRunInlineQuestion } from "@/lib/recruitmentIntelligence/delivery";

export const runtime = "nodejs";

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const gate = await requirePermission("chat.view");
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id < 1 || !canUseBot(gate.access)) return NextResponse.json({ error: "Question unavailable" }, { status: 404 });
  const updated = await query(
    `UPDATE recruitment_bot_mentions r
     SET started_at=NULL, finished_at=NULL, outcome=NULL, phase='queued', phase_detail='Queued…', error_code=NULL, error_detail=NULL, created_at=NOW(), updated_at=NOW()
     FROM messages m, conversation_members cm, recruitment_report_targets t
     WHERE r.message_id=$1 AND r.requester_id=$2
       AND (
         r.outcome IN ('failed', 'unanswered')
         OR (r.finished_at IS NULL AND COALESCE(r.started_at, r.created_at) < NOW() - INTERVAL '90 seconds')
       )
       AND m.id=r.message_id AND m.deleted_at IS NULL
       AND cm.conversation_id=r.conversation_id AND cm.user_id=$2
       AND t.conversation_id=r.conversation_id AND t.enabled
       AND NOT EXISTS(SELECT 1 FROM recruitment_report_deliveries d WHERE d.delivery_key='mention:'||r.message_id)
     RETURNING r.conversation_id`,
    [id, gate.access.user_id]
  );
  if (!updated.rowCount) return NextResponse.json({ error: "Question unavailable for retry" }, { status: 409 });
  const convId = Number(updated.rows[0].conversation_id);
  void dispatchRecruitmentQuestion(convId).catch(() => console.warn("Recruitment Chat will use inline/scheduled recovery"));
  maybeRunInlineQuestion(convId);
  return NextResponse.json({ queued: true });
}
