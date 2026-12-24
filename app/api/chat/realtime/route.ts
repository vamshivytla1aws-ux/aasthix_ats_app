import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { isChatRedisPubSubConfigured, subscribeChatEvents } from "@/lib/chat/realtimeBus";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FeedEvent = { event: string; payload: unknown };

const MAX_CONNS_PER_USER = 6;
const MAX_STREAM_LIFETIME_MS = 30 * 60_000;
const activeConnsByUser = new Map<number, number>();

function sseEvent(event: FeedEvent) {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.payload)}\n\n`;
}

export async function GET(request: Request) {
  const gate = await requirePermission("chat.view");
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const access = gate.access;

  const { searchParams } = new URL(request.url);
  const conversationIdParam = searchParams.get("conversation_id");
  const conversationId = conversationIdParam ? parsePositiveInt(conversationIdParam) : null;
  if (conversationIdParam && !conversationId) {
    return NextResponse.json({ error: "Invalid conversation_id" }, { status: 400 });
  }

  // Verify membership before opening a persistent SSE stream
  if (conversationId) {
    const memberRes = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [conversationId, access.user_id]
    );
    if (!memberRes.rowCount) {
      return NextResponse.json({ error: "Not a member of this conversation." }, { status: 403 });
    }
  }

  const currentConns = activeConnsByUser.get(access.user_id) || 0;
  if (currentConns >= MAX_CONNS_PER_USER) {
    return NextResponse.json({ error: "Too many concurrent realtime connections." }, { status: 429 });
  }
  activeConnsByUser.set(access.user_id, currentConns + 1);

  let released = false;
  const releaseConn = () => {
    if (released) return;
    released = true;
    const next = (activeConnsByUser.get(access.user_id) || 1) - 1;
    if (next <= 0) activeConnsByUser.delete(access.user_id);
    else activeConnsByUser.set(access.user_id, next);
  };

  let active = true;
  let unsubscribeBus: (() => void) | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveSleep: (() => void) | null = null;

  const stopStream = () => {
    active = false;
    unsubscribeBus?.();
    unsubscribeBus = null;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    resolveSleep?.();
    resolveSleep = null;
    releaseConn();
  };

  request.signal.addEventListener("abort", stopStream, { once: true });

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const startedAt = Date.now();
      let lastCursor = 0;
      let lastCallCursor = 0;
      let cursorsInitialized = false;
      const memberConvIds = new Set<number>();
      let memberRefreshAt = 0;
      let authRefreshAt = Date.now();

      const safeEnqueue = (chunk: string) => {
        if (!active) return false;
        try {
          controller.enqueue(encoder.encode(chunk));
          return true;
        } catch {
          stopStream();
          return false;
        }
      };

      const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
          if (!active) {
            resolve();
            return;
          }
          resolveSleep = resolve;
          sleepTimer = setTimeout(() => {
            sleepTimer = null;
            resolveSleep = null;
            resolve();
          }, ms);
        });

      async function refreshMemberConvIds() {
        const memberRes = await query(
          `SELECT conversation_id FROM conversation_members WHERE user_id = $1`,
          [access.user_id]
        );
        memberConvIds.clear();
        for (const r of memberRes.rows as Array<{ conversation_id: number }>) {
          memberConvIds.add(Number(r.conversation_id));
        }
        memberRefreshAt = Date.now();
      }

      const redisActive = isChatRedisPubSubConfigured();
      safeEnqueue(
        sseEvent({
          event: "ready",
          payload: {
            user_id: access.user_id,
            mode: redisActive ? "redis-pubsub+sse" : "sse-realtime",
            fallback: "polling",
          },
        })
      );

      await refreshMemberConvIds().catch(() => {});
      unsubscribeBus = subscribeChatEvents((evt) => {
        if (!active) return;
        if (evt.event === "reminder.fired" || evt.event === "reminder.updated") {
          const recipient = Number(evt.payload?.recipient_user_id ?? 0);
          if (recipient !== access.user_id) return;
        } else {
          if (conversationId && evt.conversation_id !== conversationId) return;
          if (!memberConvIds.has(evt.conversation_id)) return;
        }
        safeEnqueue(sseEvent({ event: evt.event, payload: evt.payload }));
      });

      heartbeatTimer = setInterval(() => {
        if (!active) return;
        safeEnqueue(`event: heartbeat\ndata: {"ts":"${new Date().toISOString()}"}\n\n`);
      }, 15_000);

      const pollIntervalMs = redisActive ? 10_000 : 2_500;

      while (active) {
        if (Date.now() - startedAt > MAX_STREAM_LIFETIME_MS) {
          stopStream();
          break;
        }
        try {
          if (!cursorsInitialized) {
            const initParams: Array<number> = [access.user_id];
            let initConvoFilter = "";
            let initCallConvoFilter = "";
            if (conversationId) {
              initParams.push(conversationId);
              initConvoFilter = ` AND m.conversation_id = $${initParams.length}`;
              initCallConvoFilter = ` AND r.conversation_id = $${initParams.length}`;
            }

            const [maxMsgRes, maxCallRes] = await Promise.all([
              query(
                `SELECT COALESCE(MAX(m.id), 0)::bigint AS max_id
                 FROM messages m
                 JOIN conversation_members cm
                   ON cm.conversation_id = m.conversation_id
                  AND cm.user_id = $1
                 WHERE 1=1 ${initConvoFilter}`,
                initParams
              ),
              query(
                `SELECT COALESCE(MAX(e.id), 0)::bigint AS max_id
                 FROM chat_call_events e
                 JOIN chat_call_rooms r ON r.id = e.room_id
                 JOIN conversation_members cm
                   ON cm.conversation_id = r.conversation_id
                  AND cm.user_id = $1
                 WHERE 1=1 ${initCallConvoFilter}`,
                initParams
              ),
            ]);

            lastCursor = Number((maxMsgRes.rows[0] as { max_id?: string | number } | undefined)?.max_id ?? 0);
            lastCallCursor = Number((maxCallRes.rows[0] as { max_id?: string | number } | undefined)?.max_id ?? 0);
            cursorsInitialized = true;
            await sleep(pollIntervalMs);
            continue;
          }

          if (Date.now() - authRefreshAt > 60_000) {
            const userActiveRes = await query(
              `SELECT COALESCE(is_active, TRUE) AS is_active FROM users WHERE id = $1 LIMIT 1`,
              [access.user_id]
            );
            const isActive = Boolean((userActiveRes.rows[0] as { is_active?: boolean } | undefined)?.is_active);
            if (!isActive) {
              stopStream();
              break;
            }
            authRefreshAt = Date.now();
          }

          if (Date.now() - memberRefreshAt > 15_000) {
            await refreshMemberConvIds().catch(() => {});
            if (conversationId && !memberConvIds.has(conversationId)) {
              stopStream();
              break;
            }
          }

          const params: Array<number> = [access.user_id, lastCursor];
          let convoFilter = "";
          if (conversationId) {
            params.push(conversationId);
            convoFilter = ` AND m.conversation_id = $${params.length}`;
          }

          const res = await query(
            `SELECT
               m.id,
               m.conversation_id,
               m.sender_id,
               CASE WHEN m.deleted_at IS NOT NULL THEN '[message deleted]' ELSE m.content END AS content,
               m.created_at,
               m.parent_message_id,
               m.is_system,
               CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_type END AS attachment_type,
               CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_url END AS attachment_url,
               CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_name END AS attachment_name,
               CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.attachment_size END AS attachment_size,
               m.delivery_state,
               m.edited_at,
               m.deleted_at,
               u.full_name AS sender_name,
               u.email AS sender_email
             FROM messages m
             JOIN users u ON u.id = m.sender_id
             JOIN conversation_members cm
               ON cm.conversation_id = m.conversation_id
              AND cm.user_id = $1
             WHERE m.id > $2
               ${convoFilter}
             ORDER BY m.id ASC
             LIMIT 100`,
            params
          );

          for (const row of res.rows as Array<Record<string, unknown>>) {
            const id = Number(row.id || 0);
            if (id > lastCursor) lastCursor = id;
            const eventName =
              row.deleted_at != null
                ? "message.deleted"
                : row.edited_at != null
                  ? "message.updated"
                  : row.parent_message_id != null
                    ? "thread.reply"
                    : "message.created";
            if (!safeEnqueue(sseEvent({ event: eventName, payload: row }))) break;
          }

          const callParams: Array<number> = [access.user_id, lastCallCursor];
          let callConvoFilter = "";
          if (conversationId) {
            callParams.push(conversationId);
            callConvoFilter = ` AND r.conversation_id = $${callParams.length}`;
          }
          const callRes = await query(
            `SELECT
               e.id, e.room_id, e.user_id, e.event_type, e.metadata, e.created_at, r.conversation_id
             FROM chat_call_events e
             JOIN chat_call_rooms r ON r.id = e.room_id
             JOIN conversation_members cm
               ON cm.conversation_id = r.conversation_id
              AND cm.user_id = $1
             WHERE e.id > $2
               ${callConvoFilter}
             ORDER BY e.id ASC
             LIMIT 100`,
            callParams
          );

          for (const row of callRes.rows as Array<Record<string, unknown>>) {
            const id = Number(row.id || 0);
            if (id > lastCallCursor) lastCallCursor = id;
            const rawType = String(row.event_type || "update")
              .toLowerCase()
              .replace(/[^a-z0-9_]+/g, "_");
            if (!safeEnqueue(sseEvent({ event: `call.${rawType}`, payload: row }))) break;
            if (!safeEnqueue(sseEvent({ event: "call.state", payload: row }))) break;
          }
        } catch (error) {
          console.error("chat/realtime poll error", error);
          safeEnqueue(
            sseEvent({
              event: "error",
              payload: { message: "Realtime stream error" },
            })
          );
        }
        await sleep(pollIntervalMs);
      }

      stopStream();
      try {
        controller.close();
      } catch {
        /* stream already closed */
      }
    },
    cancel() {
      stopStream();
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
