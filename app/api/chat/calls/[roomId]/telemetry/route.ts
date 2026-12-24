import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { isRemovedFromCallRoom, logCallEvent } from "@/lib/chatCallGovernance";
import { resolveCallCorrelationId } from "@/lib/chat/callCorrelation";
import { CallSessionValidationError, requireCallSessionId } from "@/lib/chat/callSessions";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SUB_JSON_BYTES = 8 * 1024;

function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function capJsonObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > MAX_SUB_JSON_BYTES) return null;
  return raw as Record<string, unknown>;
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

    const rate = checkSlidingRateLimit(`call-tel:${access.user_id}:${roomId}`, 60, 60_000);
    if (!rate.allowed) {
      return NextResponse.json({ operation_status: "blocked", user_message: "Too many telemetry samples." }, { status: 429 });
    }

    const roomRes = await query(
      `SELECT id, conversation_id, status FROM chat_call_rooms WHERE id = $1 LIMIT 1`,
      [roomId]
    );
    const room = roomRes.rows[0] as { id: number; conversation_id: number; status: string } | undefined;
    if (!room) {
      return NextResponse.json({ operation_status: "blocked", user_message: "Call room not found." }, { status: 404 });
    }
    if (room.status === "ended" || room.status === "cancelled") {
      return NextResponse.json({
        operation_status: "success",
        user_message: "Telemetry ignored for terminal room.",
        ignored_due_to_terminal_room: true,
      });
    }

    const memberRes = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [room.conversation_id, access.user_id]
    );
    if (!memberRes.rowCount) {
      return NextResponse.json({ operation_status: "blocked", user_message: "Not a member of this conversation." }, { status: 403 });
    }
    if (await isRemovedFromCallRoom(roomId, access.user_id)) {
      return NextResponse.json({ operation_status: "blocked", user_message: "You were removed from this live call." }, { status: 403 });
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const sessionId = requireCallSessionId(body.session_id);
    const correlationId = resolveCallCorrelationId({
      correlationHeader: request.headers.get("x-call-correlation-id"),
      idempotencyHeader: request.headers.get("x-idempotency-key"),
    });
    const reason = String(body.reason || "sample").trim().slice(0, 40) || "sample";
    const metadata = {
      reason,
      session_id: sessionId,
      livekit_identity_prefix: String(body.livekit_identity_prefix || "").slice(0, 80) || null,
      call_state: String(body.call_state || "unknown").slice(0, 40),
      connection_state: String(body.connection_state || "unknown").slice(0, 40),
      media_state: String(body.media_state || "unknown").slice(0, 40),
      publish_state: String(body.publish_state || "unknown").slice(0, 40),
      subscribe_state: String(body.subscribe_state || "unknown").slice(0, 40),
      local_audio_track_present: Boolean(body.local_audio_track_present),
      remote_audio_tracks_count: Math.max(0, Math.min(200, toFiniteNumber(body.remote_audio_tracks_count, 0))),
      audio_level: Math.max(0, Math.min(1, toFiniteNumber(body.audio_level, 0))),
      mic_enabled: Boolean(body.mic_enabled),
      camera_enabled: Boolean(body.camera_enabled),
      autoplay_blocked: Boolean(body.autoplay_blocked),
      device_state: String(body.device_state || "unknown").slice(0, 40),
      permission_state: String(body.permission_state || "unknown").slice(0, 40),
      media_error: String(body.media_error || "").slice(0, 240),
      user_agent: String(request.headers.get("user-agent") || "").slice(0, 240),
      client_ts: String(body.client_ts || new Date().toISOString()).slice(0, 64),
      joined_count_hint: Math.max(0, Math.min(500, toFiniteNumber(body.joined_count_hint, 0))),
      effective_media_state_reason: String(body.effective_media_state_reason || "").slice(0, 80),
      recovery_attempt: capJsonObject(body.recovery_attempt),
      publish_attempt_id: String(body.publish_attempt_id || "").slice(0, 120) || null,
      track_attach_count: Math.max(0, Math.min(500, toFiniteNumber(body.track_attach_count, 0))),
      remote_participant_count: Math.max(0, Math.min(500, toFiniteNumber(body.remote_participant_count, 0))),
      last_livekit_event: String(body.last_livekit_event || "").slice(0, 80) || null,
      attempt_started_at: String(body.attempt_started_at || "").slice(0, 80) || null,
      attempt_result: String(body.attempt_result || "").slice(0, 40) || null,
      call_presence_state: String(body.call_presence_state || "").slice(0, 40) || null,
      media_readiness_state: String(body.media_readiness_state || "").slice(0, 40) || null,
      receiver_join_seen_at: String(body.receiver_join_seen_at || "").slice(0, 80) || null,
      caller_bar_visible_at: String(body.caller_bar_visible_at || "").slice(0, 80) || null,
      caller_visibility_delay_ms: Math.min(600_000, toFiniteNumber(body.caller_visibility_delay_ms, -1)),
      caller_visibility_slo_miss: Boolean(body.caller_visibility_slo_miss),
      prejoin_summary: capJsonObject(body.prejoin_summary),
      selected_candidate_pair_type: String(body.selected_candidate_pair_type || "").slice(0, 30) || null,
      selected_candidate_pair_protocol: String(body.selected_candidate_pair_protocol || "").slice(0, 20) || null,
      selected_candidate_pair_rtt_ms: Math.max(0, Math.min(60_000, toFiniteNumber(body.selected_candidate_pair_rtt_ms, 0))),
      packet_loss_percent: Math.max(0, Math.min(100, toFiniteNumber(body.packet_loss_percent, 0))),
      jitter_ms: Math.max(0, Math.min(10_000, toFiniteNumber(body.jitter_ms, 0))),
      reconnect_count: Math.max(0, Math.min(1_000, toFiniteNumber(body.reconnect_count, 0))),
    };

    await query(
      `UPDATE chat_call_participants SET last_seen_at = NOW()
       WHERE room_id = $1 AND user_id = $2 AND session_id = $3 AND left_at IS NULL`,
      [roomId, access.user_id, sessionId]
    ).catch((err) => {
      console.warn("[chat-call] telemetry last_seen_at update failed", { room_id: roomId, err });
    });

    await logCallEvent({
      roomId,
      conversationId: room.conversation_id,
      userId: access.user_id,
      eventType: "media_telemetry",
      metadata,
      eventKey: `media_telemetry:${roomId}:${access.user_id}:${randomUUID()}`,
      correlationId,
    });

    return NextResponse.json({
      operation_status: "success",
      user_message: "Telemetry captured.",
      correlation_id: correlationId,
    });
  } catch (error) {
    if (error instanceof CallSessionValidationError) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: error.message },
        { status: 400 }
      );
    }
    const requestId = randomUUID();
    console.error("[chat-call] telemetry_route_error", { request_id: requestId, error });
    return NextResponse.json(
      { operation_status: "error", error: "Failed to capture telemetry.", request_id: requestId },
      { status: 500 }
    );
  }
}
