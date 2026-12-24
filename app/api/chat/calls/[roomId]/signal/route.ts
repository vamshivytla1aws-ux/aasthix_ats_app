import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import {
  canModerateCall,
  canShareByPolicy,
  getChatCallPolicy,
  isRemovedFromCallRoom,
  logCallEvent,
} from "@/lib/chatCallGovernance";
import { resolveCallCorrelationId } from "@/lib/chat/callCorrelation";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SignalType =
  | "offer"
  | "answer"
  | "ice"
  | "leave"
  | "presenting"
  | "media_repair"
  | "moderation_mute"
  | "moderation_unmute"
  | "moderation_remove"
  | "moderation_end";

const VALID_SIGNALS = new Set<SignalType>([
  "offer",
  "answer",
  "ice",
  "leave",
  "presenting",
  "media_repair",
  "moderation_mute",
  "moderation_unmute",
  "moderation_remove",
  "moderation_end",
]);

const MODERATOR_ONLY_SIGNALS = new Set<SignalType>([
  "moderation_mute",
  "moderation_unmute",
  "moderation_remove",
  "moderation_end",
  "media_repair",
]);

const MAX_SIGNAL_PAYLOAD_BYTES = 32 * 1024;

function parseSignalType(value: unknown): SignalType | null {
  const v = String(value || "").trim().toLowerCase() as SignalType;
  return VALID_SIGNALS.has(v) ? v : null;
}

export async function GET(request: Request, { params }: { params: { roomId: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const roomId = parsePositiveInt(params.roomId);
    if (!roomId) return NextResponse.json({ error: "Invalid room id." }, { status: 400 });

    const roomRes = await query(`SELECT id, conversation_id FROM chat_call_rooms WHERE id = $1 LIMIT 1`, [roomId]);
    const room = roomRes.rows[0] as { id: number; conversation_id: number } | undefined;
    if (!room) return NextResponse.json({ error: "Call room not found." }, { status: 404 });

    const memberRes = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [room.conversation_id, access.user_id]
    );
    if (!memberRes.rowCount) return NextResponse.json({ error: "Not a member of this conversation." }, { status: 403 });
    if (await isRemovedFromCallRoom(roomId, access.user_id)) {
      return NextResponse.json({ error: "You were removed from this live call." }, { status: 403 });
    }

    const url = new URL(request.url);
    const afterRaw = url.searchParams.get("after_id");
    const afterId = afterRaw === null || afterRaw === "" ? 0 : parsePositiveInt(afterRaw) ?? 0;

    const signalsRes = await query(
      `
      SELECT id, room_id, from_user_id, to_user_id, signal_type, payload, created_at
      FROM chat_call_signals
      WHERE room_id = $1
        AND id > $2
        AND (to_user_id IS NULL OR to_user_id = $3)
        AND from_user_id <> $3
      ORDER BY id ASC
      LIMIT 100
      `,
      [roomId, afterId, access.user_id]
    );
    return NextResponse.json({ signals: signalsRes.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const requestId = randomUUID();
    console.error("[chat-call] signal_fetch_error", { request_id: requestId, error });
    return NextResponse.json({ error: "Failed to fetch signals.", request_id: requestId }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { roomId: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const roomId = parsePositiveInt(params.roomId);
    if (!roomId) return NextResponse.json({ error: "Invalid room id." }, { status: 400 });

    const roomRes = await query(
      `SELECT id, conversation_id, status, created_by_user_id FROM chat_call_rooms WHERE id = $1 LIMIT 1`,
      [roomId]
    );
    const room = roomRes.rows[0] as
      | { id: number; conversation_id: number; status: string; created_by_user_id: number | null }
      | undefined;
    if (!room) return NextResponse.json({ error: "Call room not found." }, { status: 404 });
    if (room.status === "ended" || room.status === "cancelled") {
      return NextResponse.json({ error: "Call is no longer active." }, { status: 409 });
    }

    const memberRes = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [room.conversation_id, access.user_id]
    );
    if (!memberRes.rowCount) return NextResponse.json({ error: "Not a member of this conversation." }, { status: 403 });
    if (await isRemovedFromCallRoom(roomId, access.user_id)) {
      return NextResponse.json({ error: "You were removed from this live call." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }
    const correlationId = resolveCallCorrelationId({
      correlationHeader: request.headers.get("x-call-correlation-id"),
      idempotencyHeader: request.headers.get("x-idempotency-key"),
    });

    const signalType = parseSignalType((body as { signal_type?: unknown }).signal_type);
    if (!signalType) {
      return NextResponse.json({ error: "Unsupported signal_type." }, { status: 400 });
    }

    if (MODERATOR_ONLY_SIGNALS.has(signalType) && !canModerateCall(access, room.created_by_user_id)) {
      return NextResponse.json(
        { operation_status: "blocked", user_message: "Only host/admin/HR can send moderation signals." },
        { status: 403 }
      );
    }

    const rawTarget = (body as { to_user_id?: unknown }).to_user_id;
    let toUserId: number | null = null;
    if (rawTarget !== undefined && rawTarget !== null && String(rawTarget).trim() !== "") {
      const parsedTarget = parsePositiveInt(rawTarget);
      if (!parsedTarget) {
        return NextResponse.json({ error: "Invalid to_user_id." }, { status: 400 });
      }
      const targetRes = await query(
        `SELECT 1 FROM users u JOIN conversation_members cm ON cm.user_id = u.id
         WHERE u.id = $1 AND cm.conversation_id = $2 LIMIT 1`,
        [parsedTarget, room.conversation_id]
      );
      if (!targetRes.rowCount) {
        await logCallEvent({
          roomId,
          conversationId: room.conversation_id,
          userId: access.user_id,
          eventType: "signal_target_invalid",
          metadata: { target_user_id: parsedTarget },
          eventKey: `signal_target_invalid:${roomId}:${parsedTarget}:${randomUUID()}`,
        }).catch(() => {});
        return NextResponse.json({ error: "Target user is not a member of this conversation." }, { status: 403 });
      }
      toUserId = parsedTarget;
    }

    const payloadObj =
      (body as { payload?: unknown }).payload && typeof (body as { payload?: unknown }).payload === "object"
        ? (body as { payload: Record<string, unknown> }).payload
        : {};
    const payloadJson = JSON.stringify(payloadObj);
    if (Buffer.byteLength(payloadJson, "utf8") > MAX_SIGNAL_PAYLOAD_BYTES) {
      return NextResponse.json({ error: "Signal payload exceeds 32 KB limit." }, { status: 413 });
    }

    if (signalType === "presenting") {
      const policy = await getChatCallPolicy();
      const allowed = await canShareByPolicy({ access, roomId, policy });
      if (!allowed) {
        await logCallEvent({
          roomId,
          conversationId: room.conversation_id,
          userId: access.user_id,
          eventType: "share_blocked",
          metadata: { scope: policy.call_share_scope },
          correlationId,
        }).catch(() => {});
        return NextResponse.json(
          {
            operation_status: "blocked",
            user_message: "Screen share is restricted by policy.",
            hint: `Current share policy: ${policy.call_share_scope}`,
          },
          { status: 403 }
        );
      }
    }

    const ins = await query(
      `
      INSERT INTO chat_call_signals (room_id, from_user_id, to_user_id, signal_type, payload)
      VALUES ($1, $2, $3, $4, $5::jsonb)
      RETURNING id
      `,
      [roomId, access.user_id, toUserId, signalType, payloadJson]
    );
    return NextResponse.json({
      operation_status: "success",
      id: Number(ins.rows[0]?.id || 0),
      correlation_id: correlationId,
    });
  } catch (error) {
    const pgError = error as { code?: string; constraint?: string };
    if (pgError?.code === "23514" && pgError?.constraint === "chat_call_signals_type_chk") {
      return NextResponse.json(
        {
          operation_status: "blocked",
          user_message: "Call signaling schema is outdated on this environment.",
          hint: "Run latest DB migrations to allow new signal types.",
        },
        { status: 409 }
      );
    }
    const requestId = randomUUID();
    console.error("[chat-call] signal_publish_error", { request_id: requestId, error });
    return NextResponse.json({ error: "Failed to publish signal.", request_id: requestId }, { status: 500 });
  }
}
