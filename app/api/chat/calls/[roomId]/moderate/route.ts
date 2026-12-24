import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canModerateCall, isRemovedFromCallRoom, logCallEvent } from "@/lib/chatCallGovernance";
import { closeChatCallRoomTransactional } from "@/lib/chatCalls";
import { resolveCallCorrelationId } from "@/lib/chat/callCorrelation";
import {
  buildLiveKitRoomName,
  deleteLiveKitRoomBestEffort,
  removeLiveKitParticipantBestEffort,
  setLiveKitParticipantPublishBestEffort,
} from "@/lib/livekit";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Action = "end_for_all" | "remove_participant" | "mute_participant" | "unmute_participant";

async function canTargetParticipant(conversationId: number, targetUserId: number): Promise<boolean> {
  const targetRes = await query(
    `SELECT 1 FROM users u JOIN conversation_members cm ON cm.user_id = u.id
     WHERE u.id = $1 AND cm.conversation_id = $2 LIMIT 1`,
    [targetUserId, conversationId]
  );
  return targetRes.rowCount > 0;
}

async function getActiveLiveKitIdentities(roomId: number, targetUserId: number): Promise<string[]> {
  const res = await query(
    `SELECT DISTINCT livekit_identity FROM chat_call_participants
     WHERE room_id = $1 AND user_id = $2 AND livekit_identity IS NOT NULL`,
    [roomId, targetUserId]
  );
  return (res.rows as Array<{ livekit_identity?: string }>)
    .map((r) => String(r.livekit_identity || "").trim())
    .filter(Boolean);
}

export async function POST(request: Request, { params }: { params: { roomId: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const roomId = parsePositiveInt(params.roomId);
    if (!roomId) {
      return NextResponse.json({ operation_status: "blocked", user_message: "Invalid room id." }, { status: 400 });
    }

    const roomRes = await query(
      `SELECT id, conversation_id, status, created_by_user_id, title FROM chat_call_rooms WHERE id = $1 LIMIT 1`,
      [roomId]
    );
    const room = roomRes.rows[0] as
      | { id: number; conversation_id: number; status: string; created_by_user_id: number | null; title: string }
      | undefined;
    if (!room) {
      return NextResponse.json({ operation_status: "blocked", user_message: "Call room not found." }, { status: 404 });
    }

    const memberRes = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [room.conversation_id, access.user_id]
    );
    if (!memberRes.rowCount) {
      return NextResponse.json({ error: "Not a member of this conversation." }, { status: 403 });
    }
    if (await isRemovedFromCallRoom(roomId, access.user_id)) {
      return NextResponse.json({ error: "You were removed from this live call." }, { status: 403 });
    }
    if (!canModerateCall(access, room.created_by_user_id)) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Only host/admin/HR/coordinator can moderate this call." },
        { status: 403 }
      );
    }

    const requestKey = request.headers.get("x-idempotency-key")?.trim().slice(0, 120) || "";
    const correlationId = resolveCallCorrelationId({
      correlationHeader: request.headers.get("x-call-correlation-id"),
      idempotencyHeader: requestKey,
    });

    if (room.status === "ended" || room.status === "cancelled") {
      return NextResponse.json({
        operation_status: "success",
        user_message: "Call already ended.",
        room_status: "ended",
        is_active: false,
        can_join: false,
        can_end: false,
        connection_state: "idle",
        terminal_confirmed: true,
        correlation_id: correlationId,
      });
    }

    const body = await request.json().catch(() => ({}));
    const action = String((body as { action?: unknown })?.action || "") as Action;
    const targetUserId = parsePositiveInt((body as { target_user_id?: unknown })?.target_user_id);
    const liveKitRoomName = buildLiveKitRoomName(room.conversation_id, roomId);

    if (action === "end_for_all") {
      if (requestKey) {
        const existing = await query(
          `SELECT 1 FROM chat_call_events WHERE room_id = $1 AND event_key = $2 LIMIT 1`,
          [roomId, requestKey]
        );
        if (existing.rowCount) {
          return NextResponse.json({
            operation_status: "success",
            user_message: "Call already ended for all.",
            correlation_id: correlationId,
            idempotent_replay: true,
          });
        }
      }
      const closed = await closeChatCallRoomTransactional({
        roomId,
        conversationId: room.conversation_id,
        endedByUserId: access.user_id,
        reason: "moderator_end",
        systemMessage: "Call ended by moderator.",
        messageSenderId: access.user_id,
        eventUserId: access.user_id,
        eventKey: requestKey || `moderator_end:${roomId}:${access.user_id}:${randomUUID().slice(0, 8)}`,
        correlationId,
      });
      if (!closed.closed) {
        return NextResponse.json({ operation_status: "blocked", user_message: "Call already ended." }, { status: 409 });
      }
      await deleteLiveKitRoomBestEffort(liveKitRoomName);
      return NextResponse.json({
        operation_status: "success",
        user_message: "Call ended for all.",
        room_status: "ended",
        is_active: false,
        can_join: false,
        can_end: false,
        connection_state: "idle",
        event_accepted: closed.event_accepted,
        correlation_id: correlationId,
        idempotent_replay: !closed.event_accepted,
      });
    }

    if (!targetUserId) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Target participant is required." },
        { status: 400 }
      );
    }
    if (!(await canTargetParticipant(room.conversation_id, targetUserId))) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Target participant is invalid or no longer in this conversation." },
        { status: 409 }
      );
    }

    if (action === "remove_participant") {
      if (requestKey) {
        const existing = await query(
          `SELECT 1 FROM chat_call_events WHERE room_id = $1 AND event_key = $2 LIMIT 1`,
          [roomId, requestKey]
        );
        if (existing.rowCount) {
          return NextResponse.json({
            operation_status: "success",
            user_message: "Participant already removed.",
            correlation_id: correlationId,
            idempotent_replay: true,
          });
        }
      }
      const identities = await getActiveLiveKitIdentities(roomId, targetUserId);
      await query(
        `UPDATE chat_call_participants SET left_at = NOW() WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL`,
        [roomId, targetUserId]
      );
      await query(
        `INSERT INTO chat_call_removed_participants (room_id, user_id, removed_by_user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (room_id, user_id)
         DO UPDATE SET removed_by_user_id = EXCLUDED.removed_by_user_id, created_at = NOW()`,
        [roomId, targetUserId, access.user_id]
      );
      await query(`INSERT INTO messages (conversation_id, sender_id, content, is_system) VALUES ($1, $2, $3, TRUE)`, [
        room.conversation_id,
        access.user_id,
        "Participant removed from call by moderator.",
      ]);
      await query(
        `INSERT INTO chat_call_signals (room_id, from_user_id, to_user_id, signal_type, payload)
         VALUES ($1, $2, $3, 'moderation_remove', '{}'::jsonb)`,
        [roomId, access.user_id, targetUserId]
      ).catch((err) => {
        console.warn("[chat-call] moderation_remove signal insert failed", { room_id: roomId, err });
      });
      await Promise.all(identities.map((id) => removeLiveKitParticipantBestEffort(liveKitRoomName, id)));
      await logCallEvent({
        roomId,
        conversationId: room.conversation_id,
        userId: access.user_id,
        eventType: "remove_participant",
        metadata: { target_user_id: targetUserId },
        eventKey: requestKey || `participant_removed:${roomId}:${targetUserId}:${randomUUID().slice(0, 8)}`,
        correlationId,
      });
      return NextResponse.json({
        operation_status: "success",
        user_message: "Participant removed.",
        correlation_id: correlationId,
      });
    }

    if (action === "mute_participant" || action === "unmute_participant") {
      if (requestKey) {
        const existing = await query(
          `SELECT 1 FROM chat_call_events WHERE room_id = $1 AND event_key = $2 LIMIT 1`,
          [roomId, requestKey]
        );
        if (existing.rowCount) {
          return NextResponse.json({
            operation_status: "success",
            user_message: action === "mute_participant" ? "Participant already muted." : "Participant already unmuted.",
            correlation_id: correlationId,
            idempotent_replay: true,
          });
        }
      }
      const muteFlag = action === "mute_participant";
      const identities = await getActiveLiveKitIdentities(roomId, targetUserId);
      await query(
        `UPDATE chat_call_participants SET muted = $3 WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL`,
        [roomId, targetUserId, muteFlag]
      );
      await query(`INSERT INTO messages (conversation_id, sender_id, content, is_system) VALUES ($1, $2, $3, TRUE)`, [
        room.conversation_id,
        access.user_id,
        muteFlag ? "Participant muted by moderator." : "Participant unmuted by moderator.",
      ]);
      await query(
        `INSERT INTO chat_call_signals (room_id, from_user_id, to_user_id, signal_type, payload)
         VALUES ($1, $2, $3, $4, '{}'::jsonb)`,
        [roomId, access.user_id, targetUserId, muteFlag ? "moderation_mute" : "moderation_unmute"]
      ).catch((err) => {
        console.warn("[chat-call] moderation_mute signal insert failed", { room_id: roomId, err });
      });
      await Promise.all(
        identities.map((id) => setLiveKitParticipantPublishBestEffort(liveKitRoomName, id, !muteFlag))
      );
      await logCallEvent({
        roomId,
        conversationId: room.conversation_id,
        userId: access.user_id,
        eventType: muteFlag ? "mute_participant" : "unmute_participant",
        metadata: { target_user_id: targetUserId },
        eventKey:
          requestKey ||
          `${muteFlag ? "participant_muted" : "participant_unmuted"}:${roomId}:${targetUserId}:${randomUUID().slice(0, 8)}`,
        correlationId,
      });
      return NextResponse.json({
        operation_status: "success",
        user_message: muteFlag ? "Participant muted." : "Participant unmuted.",
        correlation_id: correlationId,
      });
    }

    return NextResponse.json(
      { operation_status: "blocked", user_message: "Unsupported moderation action." },
      { status: 400 }
    );
  } catch (error) {
    const requestId = randomUUID();
    console.error("[chat-call] moderate_route_error", { request_id: requestId, error });
    return NextResponse.json(
      { operation_status: "error", error: "Failed to moderate call.", request_id: requestId },
      { status: 500 }
    );
  }
}
