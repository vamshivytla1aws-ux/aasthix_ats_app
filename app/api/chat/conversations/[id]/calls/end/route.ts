import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canModerateCall, isRemovedFromCallRoom } from "@/lib/chatCallGovernance";
import { closeChatCallRoomTransactional, expireStaleChatCallSessions } from "@/lib/chatCalls";
import { resolveCallCorrelationId } from "@/lib/chat/callCorrelation";
import { buildLiveKitRoomName, deleteLiveKitRoomBestEffort } from "@/lib/livekit";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const conversationId = parsePositiveInt(params.id);
    if (!conversationId) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Invalid conversation id.", error: "Invalid conversation id." },
        { status: 400 }
      );
    }

    const memberRes = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [conversationId, access.user_id]
    );
    if (!memberRes.rowCount) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Not a member of this conversation.", error: "Not a member of this conversation." },
        { status: 403 }
      );
    }

    const requestKey = request.headers.get("x-idempotency-key")?.trim().slice(0, 120) || "";
    const correlationId = resolveCallCorrelationId({
      correlationHeader: request.headers.get("x-call-correlation-id"),
      idempotencyHeader: requestKey,
    });

    const roomRes = await query(
      `SELECT id, title, created_by_user_id
       FROM chat_call_rooms
       WHERE conversation_id = $1 AND status IN ('active','scheduled')
       ORDER BY id DESC LIMIT 1`,
      [conversationId]
    );
    const room = roomRes.rows[0] as
      | { id: number; title: string; created_by_user_id: number | null }
      | undefined;
    if (!room) {
      return NextResponse.json({
        operation_status: "success",
        user_message: "Call already ended.",
        room_closed_reason: "ended",
      });
    }
    const roomId = Number(room.id);
    await expireStaleChatCallSessions({ roomId });

    if (await isRemovedFromCallRoom(roomId, access.user_id)) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "You were removed from this live call." },
        { status: 403 }
      );
    }
    if (!canModerateCall(access, room.created_by_user_id)) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Only host/admin/HR/coordinator can end this call for everyone." },
        { status: 403 }
      );
    }

    const closed = await closeChatCallRoomTransactional({
      roomId,
      conversationId,
      endedByUserId: access.user_id,
      reason: "ended",
      systemMessage: "Call ended.",
      messageSenderId: access.user_id,
      eventUserId: access.user_id,
      eventKey: requestKey || `call_end:${roomId}:${access.user_id}:${randomUUID().slice(0, 8)}`,
      correlationId,
    });
    if (!closed.closed) {
      return NextResponse.json({
        operation_status: "success",
        user_message: "Call already ended.",
        room_closed_reason: "ended",
        correlation_id: correlationId,
        idempotent_replay: true,
      });
    }

    await deleteLiveKitRoomBestEffort(buildLiveKitRoomName(conversationId, roomId));

    return NextResponse.json({
      operation_status: "success",
      user_message: "Call ended successfully.",
      room_id: roomId,
      room_closed_reason: "ended",
      room_status: "ended",
      is_active: false,
      can_join: false,
      can_end: false,
      connection_state: "idle",
      event_accepted: closed.event_accepted,
      correlation_id: correlationId,
      idempotent_replay: !closed.event_accepted,
    });
  } catch (error) {
    const requestId = randomUUID();
    console.error("[chat-call] calls_end_short_route_error", { request_id: requestId, error });
    return NextResponse.json(
      { operation_status: "error", user_message: "Unable to end call.", error: "Failed to end call.", request_id: requestId },
      { status: 500 }
    );
  }
}
