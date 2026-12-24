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
let subReady = false;
let subPromise: Promise<void> | null = null;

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
      retryStrategy: (times) => Math.min(times * 500, 10_000),
    });
    client.on("error", () => {});
    pubClient = client;
  } catch {
    pubClient = null;
  }
  return pubClient;
}

function ensureSubClient(): void {
  if (subReady || subPromise) return;
  const url = redisUrl();
  if (!url) return;
  try {
    const client = new Redis(url, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
      retryStrategy: (times) => Math.min(times * 500, 10_000),
    });
    client.on("error", () => {
      subReady = false;
    });
    client.on("ready", () => {
      if (subClient === client) subReady = true;
    });
    client.on("close", () => {
      subReady = false;
    });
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
    subClient = client;
    subPromise = client
      .subscribe(CHANNEL)
      .then(() => {
        subReady = true;
      })
      .catch(() => {
        subReady = false;
      })
      .finally(() => {
        subPromise = null;
      });
  } catch {
    subClient = null;
    subReady = false;
  }
}

export function isChatRedisPubSubConfigured(): boolean {
  return Boolean(redisUrl());
}

export function publishChatEvent(
  event: ChatRealtimeEventName,
  conversationId: number,
  payload: Record<string, unknown> = {}
): void {
  const message: ChatRealtimeEvent = {
    event,
    conversation_id: Number(conversationId),
    payload: { ...payload, conversation_id: Number(conversationId) },
    ts: new Date().toISOString(),
  };

  const pub = getPubClient();
  if (pub) {
    void pub.publish(CHANNEL, JSON.stringify(message)).catch(() => {
      localEmitter.emit("event", message);
    });
    // Only emit locally when the Redis subscriber is not yet confirmed subscribed.
    if (!subReady) {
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
