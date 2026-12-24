import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, { params }: { params: { id: string; inviteId: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const conversationId = parsePositiveInt(params.id);
    const inviteId = parsePositiveInt(params.inviteId);
    if (!conversationId || !inviteId) {
      return NextResponse.json({ error: "Invalid id." }, { status: 400 });
    }

    const member = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, access.user_id]
    );
    if (!member.rowCount) {
      return NextResponse.json({ error: "Not authorized for this conversation." }, { status: 403 });
    }

    const upd = await query(
      `UPDATE chat_external_invites
       SET revoked_at = COALESCE(revoked_at, NOW()), revoked_by = COALESCE(revoked_by, $3)
       WHERE id = $1 AND conversation_id = $2
       RETURNING id`,
      [inviteId, conversationId, access.user_id]
    );
    if (!upd.rowCount) {
      return NextResponse.json({ error: "Invite not found." }, { status: 404 });
    }

    await writeAuditLog({
      actorUserId: access.user_id,
      action: "chat.external_invite.revoked",
      metadata: { conversation_id: conversationId, invite_id: inviteId },
    });

    return NextResponse.json({ operation_status: "success", user_message: "External access removed." });
  } catch (error) {
    console.error("chat/external-invites/[inviteId] DELETE", error);
    return NextResponse.json({ error: "Failed to remove external access." }, { status: 500 });
  }
}
