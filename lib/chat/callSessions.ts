import { createHash } from "node:crypto";
import { buildLiveKitIdentity } from "@/lib/livekit";

export class CallSessionValidationError extends Error {
  constructor(message = "session_id is required.") {
    super(message);
    this.name = "CallSessionValidationError";
  }
}

export function normalizeCallSessionId(value: unknown): string | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleaned) return null;
  // Append a short hash when unsafe characters were stripped so distinct inputs never collide.
  if (cleaned !== raw) {
    const suffix = createHash("sha256").update(raw).digest("hex").slice(0, 8);
    return `${cleaned.slice(0, 71)}-${suffix}`;
  }
  return cleaned.slice(0, 80);
}

export function normalizeCallClientKind(value: unknown, userAgent?: string | null) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "desktop" || raw === "mobile" || raw === "web") return raw;
  const ua = String(userAgent || "").toLowerCase();
  if (ua.includes("electron") || ua.includes("ats-app")) return "desktop";
  if (/android|iphone|ipad|mobile/.test(ua)) return "mobile";
  return "web";
}

export function requireCallSessionId(value: unknown): string {
  const sessionId = normalizeCallSessionId(value);
  if (!sessionId) {
    throw new CallSessionValidationError("session_id is required.");
  }
  return sessionId;
}

export function buildCallLiveKitIdentity(input: {
  userId: number;
  roomId: number;
  sessionId: string;
}) {
  return buildLiveKitIdentity({
    userId: input.userId,
    roomId: input.roomId,
    sessionId: input.sessionId,
  });
}
