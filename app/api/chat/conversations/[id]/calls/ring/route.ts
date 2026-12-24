import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { isRemovedFromCallRoom, logCallEvent } from "@/lib/chatCallGovernance";
import { resolveCallCorrelationId } from "@/lib/chat/callCorrelation";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";
import { expireStaleChatCallSessions } from "@/lib/chatCalls";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const conversationId = parsePositiveInt(params.id);
    if (!conversationId) return NextResponse.json({ error: "Invalid conversation id." }, { status: 400 });

    const memberRes = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [conversationId, access.user_id]
    );
    if (!memberRes.rowCount) {
      return NextResponse.json({ error: "Not a member of this conversation." }, { status: 403 });
    }

    const rate = checkSlidingRateLimit(`call-ring:${access.user_id}:${conversationId}`, 5, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Please wait before ringing again." },
        { status: 429 }
      );
    }

    const roomRes = await query(
      `SELECT id, title FROM chat_call_rooms WHERE conversation_id = $1 AND status IN ('active','scheduled') ORDER BY id DESC LIMIT 1`,
      [conversationId]
    );
    const room = roomRes.rows[0] as { id: number; title: string } | undefined;
    if (!room) {
      return NextResponse.json({ operation_status: "blocked", user_message: "No active call to ring." }, { status: 409 });
    }
    const roomId = Number(room.id);
    await expireStaleChatCallSessions({ roomId });

    if (await isRemovedFromCallRoom(roomId, access.user_id)) {
      return NextResponse.json({ operation_status: "blocked", user_message: "You were removed from this live call." }, { status: 403 });
    }

    const requestKey = request.headers.get("x-idempotency-key")?.trim().slice(0, 120) || "";
    const correlationId = resolveCallCorrelationId({
      correlationHeader: request.headers.get("x-call-correlation-id"),
      idempotencyHeader: requestKey,
    });
    const ringLogged = await logCallEvent({
      roomId,
      conversationId,
      userId: access.user_id,
      eventType: "ring",
      eventKey: requestKey || `ring:${roomId}:${access.user_id}:${randomUUID().slice(0, 8)}`,
      metadata: { title: room.title },
      correlationId,
    });
    if (ringLogged) {
      await query(
        `INSERT INTO messages (conversation_id, sender_id, content, is_system) VALUES ($1, $2, $3, TRUE)`,
        [conversationId, access.user_id, `Incoming call: ${room.title}`]
      );
    }
    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [conversationId]).catch(() => {});
    return NextResponse.json({
      operation_status: "success",
      user_message: "Call ring signal sent.",
      room_id: roomId,
      correlation_id: correlationId,
      event_accepted: ringLogged,
      idempotent_replay: !ringLogged,
    });
  } catch (error) {
    console.error("[chat-call] ring_route_error", error);
    return NextResponse.json(
      { operation_status: "error", error: "Failed to ring participants." },
      { status: 500 }
    );
  }
}
