import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { requireConversationMember } from "@/lib/chat/v2";
import { publishChatEvent } from "@/lib/chat/realtimeBus";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getActiveMessageMeta(messageId: number) {
  const res = await query(
    `SELECT conversation_id, deleted_at FROM messages WHERE id = $1 LIMIT 1`,
    [messageId]
  );
  return (res.rows[0] as { conversation_id: number; deleted_at: string | null } | undefined) ?? null;
}

async function fetchReactionSummary(messageId: number) {
  const res = await query(
    `SELECT
       mr.emoji,
       COUNT(*)::int AS count,
       jsonb_agg(jsonb_build_object('user_id', u.id, 'full_name', u.full_name) ORDER BY u.full_name) AS users
     FROM message_reactions mr
     JOIN users u ON u.id = mr.user_id
     WHERE mr.message_id = $1
     GROUP BY mr.emoji
     ORDER BY mr.emoji`,
    [messageId]
  );
  return res.rows;
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const messageId = parsePositiveInt(params.id);
    if (!messageId) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    const meta = await getActiveMessageMeta(messageId);
    if (!meta || meta.deleted_at) return NextResponse.json({ error: "Message not found" }, { status: 404 });
    if (!(await requireConversationMember(meta.conversation_id, access.user_id))) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const emoji = String((body as { emoji?: unknown } | null)?.emoji || "").trim();
    if (!emoji || emoji.length > 32) {
      return NextResponse.json({ error: "Valid emoji required (max 32 chars)." }, { status: 400 });
    }

    const countRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM message_reactions WHERE message_id = $1 AND user_id = $2`,
      [messageId, access.user_id]
    );
    if (Number((countRes.rows[0] as { cnt?: number } | undefined)?.cnt || 0) >= 20) {
      return NextResponse.json({ error: "Reaction limit reached for this message." }, { status: 400 });
    }

    await query(
      `INSERT INTO message_reactions (message_id, user_id, emoji)
       VALUES ($1, $2, $3)
       ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
      [messageId, access.user_id, emoji]
    );
    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [meta.conversation_id]);

    const reactions = await fetchReactionSummary(messageId);
    publishChatEvent("reaction.updated", meta.conversation_id, { message_id: messageId, reactions });

    return NextResponse.json({
      operation_status: "success",
      user_message: "Reaction added.",
      reactions,
    });
  } catch (error) {
    console.error("chat/reaction POST", error);
    return NextResponse.json({ error: "Failed to add reaction" }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const messageId = parsePositiveInt(params.id);
    if (!messageId) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    const meta = await getActiveMessageMeta(messageId);
    if (!meta) return NextResponse.json({ error: "Message not found" }, { status: 404 });
    if (!(await requireConversationMember(meta.conversation_id, access.user_id))) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const emoji = String(searchParams.get("emoji") || "").trim();
    if (!emoji || emoji.length > 32) {
      return NextResponse.json({ error: "emoji query param required" }, { status: 400 });
    }

    const del = await query(
      `DELETE FROM message_reactions
       WHERE message_id = $1 AND user_id = $2 AND emoji = $3
       RETURNING emoji`,
      [messageId, access.user_id, emoji]
    );
    if (!del.rowCount) {
      return NextResponse.json({ error: "Reaction not found." }, { status: 404 });
    }
    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [meta.conversation_id]);

    const reactions = await fetchReactionSummary(messageId);
    publishChatEvent("reaction.updated", meta.conversation_id, { message_id: messageId, reactions });

    return NextResponse.json({
      operation_status: "success",
      user_message: "Reaction removed.",
      reactions,
    });
  } catch (error) {
    console.error("chat/reaction DELETE", error);
    return NextResponse.json({ error: "Failed to remove reaction" }, { status: 500 });
  }
}
