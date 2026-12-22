import { EventEmitter } from "node:events";
import Redis from "ioredis";

export type ChatRealtimeEventName =
  | "message.created"
  | "message.updated"
  | "message.deleted"
  | "thread.reply"
  | "reaction.updated"
  | "conversation.updated"
  | "member.changed"
  | "recruitment.status"
  | "reminder.fired"
  | "reminder.updated";

export type ChatRealtimeEvent = {
  event: ChatRealtimeEventName;
  conversation_id: number;
  payload: Record<string, unknown>;
  ts: string;
};

const CHANNEL = "ats:chat:events";
const localEmitter = new EventEmitter();
localEmitter.setMaxListeners(500);

let pubClient: Redis | null | undefined;
let subClient: Redis | null | undefined;
let subAttached = false;

function redisUrl(): string | null {
  const raw = process.env.REDIS_URL?.trim();
  return raw ? raw : null;
}

function getPubClient(): Redis | null {
  if (pubClient !== undefined) return pubClient;
  const url = redisUrl();
  if (!url) {
    pubClient = null;
    return null;
  }
  try {
    const client = new Redis(url, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      lazyConnect: true,
      retryStrategy: (times) => (times > 5 ? null : Math.min(times * 500, 3000)),
    });
    client.on("error", () => {});
    pubClient = client;
  } catch {
    pubClient = null;
  }
  return pubClient;
}

function ensureSubClient(): void {
  if (subAttached) return;
  const url = redisUrl();
  if (!url) return;
  subAttached = true;
  try {
    const client = new Redis(url, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
      retryStrategy: (times) => (times > 5 ? null : Math.min(times * 500, 3000)),
    });
    client.on("error", () => {});
    client.on("message", (_channel, raw) => {
      try {
        const parsed = JSON.parse(raw) as ChatRealtimeEvent;
        if (parsed && typeof parsed.conversation_id === "number" && parsed.event) {
          localEmitter.emit("event", parsed);
        }
      } catch {
        /* ignore malformed pub/sub message */
      }
    });
    void client.subscribe(CHANNEL).catch(() => {});
    subClient = client;
  } catch {
    subClient = null;
  }
}

export function isChatRedisPubSubConfigured(): boolean {
  return Boolean(redisUrl());
}

export function publishChatEvent(
  event: ChatRealtimeEventName,
  conversationId: number,
  payload: Record<string, unknown> = {},
): void {
  const message: ChatRealtimeEvent = {
    event,
    conversation_id: Number(conversationId),
    payload: { ...payload, conversation_id: Number(conversationId) },
    ts: new Date().toISOString(),
  };

  // Emit locally for single-node setups when Redis subscriber is not connected.
  const pub = getPubClient();
  if (pub) {
    void pub.publish(CHANNEL, JSON.stringify(message)).catch(() => {
      localEmitter.emit("event", message);
    });
    if (!subClient) {
      localEmitter.emit("event", message);
    }
    return;
  }
  localEmitter.emit("event", message);
}

export function subscribeChatEvents(listener: (evt: ChatRealtimeEvent) => void): () => void {
  ensureSubClient();
  localEmitter.on("event", listener);
  return () => {
    localEmitter.off("event", listener);
  };
}
