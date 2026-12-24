import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { requireConversationMember } from "@/lib/chat/v2";
import { publishChatEvent } from "@/lib/chat/realtimeBus";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isChatAdminRole(role: string | null | undefined): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  return normalized === "admin" || normalized === "workspace_owner" || normalized === "owner";
}

async function getMessageMeta(messageId: number) {
  const res = await query(
    `SELECT id, conversation_id, sender_id, deleted_at, is_system FROM messages WHERE id = $1 LIMIT 1`,
    [messageId]
  );
  return (
    (res.rows[0] as
      | { id: number; conversation_id: number; sender_id: number; deleted_at: string | null; is_system: boolean }
      | undefined) ?? null
  );
}

async function getPolicyFlags(): Promise<{ allowEdit: boolean; allowDelete: boolean }> {
  try {
    const res = await query(
      `SELECT allow_message_edit, allow_message_delete FROM chat_policies ORDER BY id DESC LIMIT 1`
    );
    const row = res.rows[0] as { allow_message_edit?: boolean; allow_message_delete?: boolean } | undefined;
    return {
      allowEdit: row?.allow_message_edit !== false,
      allowDelete: row?.allow_message_delete !== false,
    };
  } catch {
    return { allowEdit: true, allowDelete: true };
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const messageId = parsePositiveInt(params.id);
    if (!messageId) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const meta = await getMessageMeta(messageId);
    if (!meta) return NextResponse.json({ error: "Message not found" }, { status: 404 });
    if (!(await requireConversationMember(meta.conversation_id, access.user_id))) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }
    if (meta.deleted_at) {
      return NextResponse.json({ error: "Deleted messages cannot be edited." }, { status: 400 });
    }
    if (meta.is_system) {
      return NextResponse.json({ error: "System messages cannot be edited." }, { status: 403 });
    }

    const isElevated = isChatAdminRole(access.role);
    if (Number(meta.sender_id) !== Number(access.user_id) && !isElevated) {
      return NextResponse.json({ error: "Only sender or admin can edit message" }, { status: 403 });
    }

    const policy = await getPolicyFlags();
    if (!policy.allowEdit && !isElevated) {
      return NextResponse.json({ error: "Editing messages is disabled by workspace policy." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const content = String((body as { content?: unknown } | null)?.content || "").trim();
    if (!content) return NextResponse.json({ error: "content required" }, { status: 400 });
    if (content.length > 4000) return NextResponse.json({ error: "Message too long (max 4000 chars)" }, { status: 400 });

    const upd = await query(
      `UPDATE messages
       SET content = $1, edited_at = NOW(), edited_by = $2
       WHERE id = $3 AND deleted_at IS NULL
       RETURNING id, conversation_id, sender_id, content, is_system, created_at,
                 attachment_type, attachment_url, attachment_name, attachment_size,
                 parent_message_id, delivery_state, edited_at, edited_by, deleted_at, deleted_by`,
      [content, access.user_id, messageId]
    );
    if (!upd.rowCount) {
      return NextResponse.json({ error: "Message not found or already deleted." }, { status: 404 });
    }

    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [meta.conversation_id]);
    await writeAuditLog({
      actorUserId: access.user_id,
      action: "chat.message.updated",
      metadata: { message_id: messageId, conversation_id: meta.conversation_id },
    }).catch(() => {});
    publishChatEvent("message.updated", meta.conversation_id, upd.rows[0] as Record<string, unknown>);

    return NextResponse.json({
      operation_status: "success",
      user_message: "Message updated.",
      message: upd.rows[0],
    });
  } catch (error) {
    console.error("chat/message PATCH", error);
    return NextResponse.json({ error: "Failed to update message" }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const messageId = parsePositiveInt(params.id);
    if (!messageId) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const meta = await getMessageMeta(messageId);
    if (!meta) return NextResponse.json({ error: "Message not found" }, { status: 404 });
    if (!(await requireConversationMember(meta.conversation_id, access.user_id))) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }
    if (meta.is_system) {
      return NextResponse.json({ error: "System messages cannot be deleted." }, { status: 403 });
    }

    const isElevated = isChatAdminRole(access.role);
    if (Number(meta.sender_id) !== Number(access.user_id) && !isElevated) {
      return NextResponse.json({ error: "Only sender or admin can delete message" }, { status: 403 });
    }

    const policy = await getPolicyFlags();
    if (!policy.allowDelete && !isElevated) {
      return NextResponse.json({ error: "Deleting messages is disabled by workspace policy." }, { status: 403 });
    }

    const del = await query(
      `UPDATE messages
       SET deleted_at = COALESCE(deleted_at, NOW()),
           deleted_by = COALESCE(deleted_by, $1),
           content = '',
           attachment_type = NULL,
           attachment_url = NULL,
           attachment_name = NULL,
           attachment_size = NULL
       WHERE id = $2
       RETURNING id`,
      [access.user_id, messageId]
    );
    if (!del.rowCount) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }
    // Remove mention index entries so deleted messages are no longer discoverable via mention search.
    await query(`DELETE FROM message_mentions WHERE message_id = $1`, [messageId]).catch(() => {});
    await query(`DELETE FROM conversation_pins WHERE message_id = $1`, [messageId]).catch(() => {});
    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [meta.conversation_id]);
    await writeAuditLog({
      actorUserId: access.user_id,
      action: "chat.message.deleted",
      metadata: { message_id: messageId, conversation_id: meta.conversation_id },
    }).catch(() => {});
    publishChatEvent("message.deleted", meta.conversation_id, {
      id: messageId,
      conversation_id: meta.conversation_id,
      deleted_at: new Date().toISOString(),
    });

    return NextResponse.json({
      operation_status: "success",
      user_message: "Message deleted.",
    });
  } catch (error) {
    console.error("chat/message DELETE", error);
    return NextResponse.json({ error: "Failed to delete message" }, { status: 500 });
  }
}
