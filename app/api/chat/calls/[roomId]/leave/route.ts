import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { logCallEvent } from "@/lib/chatCallGovernance";
import {
  buildFreshChatCallSessionWhereClause,
  closeChatCallRoomTransactional,
  expireStaleChatCallSessions,
} from "@/lib/chatCalls";
import { resolveCallCorrelationId } from "@/lib/chat/callCorrelation";
import { CallSessionValidationError, requireCallSessionId } from "@/lib/chat/callSessions";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: { roomId: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const roomId = parsePositiveInt(params.roomId);
    if (!roomId) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Invalid room id.", error: "Invalid room id." },
        { status: 400 }
      );
    }

    const roomRes = await query(
      `SELECT id, conversation_id FROM chat_call_rooms WHERE id = $1 LIMIT 1`,
      [roomId]
    );
    const room = roomRes.rows[0] as { id: number; conversation_id: number } | undefined;
    if (!room) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Call room not found.", error: "Call room not found." },
        { status: 404 }
      );
    }

    const member = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [room.conversation_id, access.user_id]
    );
    if (!member.rowCount) {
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
    const body = await request.json().catch(() => ({}));
    const sessionId = requireCallSessionId((body as { session_id?: unknown })?.session_id);
    await expireStaleChatCallSessions({ roomId });

    const leaveRes = await query(
      `
      UPDATE chat_call_participants
      SET left_at = NOW()
      WHERE room_id = $1
        AND user_id = $2
        AND session_id = $3
        AND left_at IS NULL
      `,
      [roomId, access.user_id, sessionId]
    );

    if (!leaveRes.rowCount) {
      return NextResponse.json({
        operation_status: "success",
        user_message: "Session already left.",
        session_id: sessionId,
        correlation_id: correlationId,
        idempotent_replay: true,
      });
    }

    const openParticipants = await query(
      `SELECT 1 FROM chat_call_participants p WHERE room_id = $1 AND ${buildFreshChatCallSessionWhereClause("p")} LIMIT 1`,
      [roomId]
    );
    if (!openParticipants.rowCount) {
      await closeChatCallRoomTransactional({
        roomId,
        conversationId: room.conversation_id,
        endedByUserId: access.user_id,
        reason: "last_participant_left",
        systemMessage: "Call ended.",
        messageSenderId: access.user_id,
        eventUserId: access.user_id,
        eventKey: requestKey || `call_end:${roomId}:${access.user_id}:${sessionId}`,
        correlationId,
      });
    } else {
      const eventAccepted = await logCallEvent({
        roomId,
        conversationId: room.conversation_id,
        userId: access.user_id,
        eventType: "drop",
        eventKey: requestKey || `call_drop:${roomId}:${access.user_id}:${sessionId}`,
        metadata: { session_id: sessionId },
        correlationId,
      });
      if (eventAccepted) {
        await query(
          `INSERT INTO messages (conversation_id, sender_id, content, is_system) VALUES ($1, $2, $3, TRUE)`,
          [room.conversation_id, access.user_id, "Left call."]
        );
      }
    }
    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [room.conversation_id]).catch(() => {});

    return NextResponse.json({
      operation_status: "success",
      user_message: "Left call room.",
      session_id: sessionId,
      correlation_id: correlationId,
    });
  } catch (error) {
    if (error instanceof CallSessionValidationError) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: error.message, error: error.message },
        { status: 400 }
      );
    }
    const requestId = randomUUID();
    console.error("[chat-call] leave_route_error", { request_id: requestId, error });
    return NextResponse.json(
      { operation_status: "error", user_message: "Unable to leave call.", error: "Failed to leave call room.", request_id: requestId },
      { status: 500 }
    );
  }
}
