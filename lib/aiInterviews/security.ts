import { NextResponse } from "next/server";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

export const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

export function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return NextResponse.json(body, { ...init, headers });
}

export const ALLOWED_RECORDING_MIME_TYPES = new Set([
  "video/webm",
  "video/mp4",
  "video/x-matroska",
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
]);

export const ALLOWED_ANSWER_AUDIO_MIME_TYPES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/mp3",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/aac",
  "audio/flac",
  "video/webm",
]);

export function normalizeRecordingMimeType(raw: unknown): string | null {
  const base = String(raw || "").split(";")[0].trim().toLowerCase();
  return ALLOWED_RECORDING_MIME_TYPES.has(base) ? base : null;
}

export function normalizeAnswerAudioMimeType(raw: unknown): string | null {
  const base = String(raw || "").split(";")[0].trim().toLowerCase();
  return ALLOWED_ANSWER_AUDIO_MIME_TYPES.has(base) ? base : null;
}

export function detectMediaMimeFromMagicBytes(buf: Buffer): string | null {
  if (buf.length < 4) return null;
  // EBML (WebM / Matroska)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return "video/webm";
  }
  // ISO BMFF (MP4 / M4A)
  if (buf.length >= 8 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
    return "video/mp4";
  }
  // Ogg container
  if (buf.subarray(0, 4).toString("ascii") === "OggS") {
    return "audio/ogg";
  }
  // FLAC
  if (buf.subarray(0, 4).toString("ascii") === "fLaC") {
    return "audio/flac";
  }
  // WAV (RIFF....WAVE)
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WAVE"
  ) {
    return "audio/wav";
  }
  // MP3 (ID3 tag or MPEG frame sync)
  if (buf.subarray(0, 3).toString("ascii") === "ID3") {
    return "audio/mpeg";
  }
  if (buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0) {
    // Distinguish ADTS AAC (layer 00) from MP3 sync
    return (buf[1] & 0x06) === 0 ? "audio/aac" : "audio/mpeg";
  }
  return null;
}

export class PayloadTooLargeError extends Error {
  status = 413;
  constructor(message = "Uploaded payload exceeds the maximum allowed size") {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

export async function readBoundedBody(request: Request, maxBytes: number): Promise<Buffer> {
  const limit = Math.max(1, Math.floor(maxBytes));
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > limit) {
      throw new PayloadTooLargeError();
    }
  }
  if (!request.body) {
    return Buffer.alloc(0);
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export function checkAiInterviewRateLimit(
  request: Request,
  scope: string,
  subjectKey: string | number,
  limit: number,
  windowMs: number
): NextResponse | null {
  const key = `ai-interview:${scope}:${subjectKey}:${getClientIp(request)}`;
  const check = checkSlidingRateLimit(key, limit, windowMs);
  if (check.allowed) return null;
  return NextResponse.json(
    { error: "Too many requests. Please slow down and try again shortly." },
    {
      status: 429,
      headers: {
        "Retry-After": String(check.retryAfterSec),
        "Cache-Control": "private, no-store",
      },
    }
  );
}

export function clampJsonMetadata(value: unknown, maxBytes = 4096): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  try {
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized, "utf8") <= maxBytes) {
      return value as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return { truncated: true };
}

export function safeUploadErrorMessage(error: unknown, fallback: string): { status: number; message: string } {
  if (error instanceof PayloadTooLargeError) {
    return { status: 413, message: error.message };
  }
  if (error instanceof Error) {
    const safePrefixes = [
      "Recording chunk is too large",
      "Recording exceeds",
      "No recording chunks",
      "Unsupported recording",
      "Only JPEG",
      "Interview snapshot exceeds",
      "Desktop snapshot exceeds",
      "Incident snapshot exceeds",
      "Unsupported answer audio",
      "Answer audio exceeds",
      "Answer record is unavailable",
      "Invalid recording identifier",
      "Invalid recording path",
      "Snapshot file is invalid",
      "Audio file is invalid",
      "Chunk file is invalid",
      "Snapshot limit reached",
    ];
    if (safePrefixes.some((prefix) => error.message.startsWith(prefix))) {
      return { status: 400, message: error.message };
    }
  }
  return { status: 400, message: fallback };
}

export function shouldIncludePublicUrl(body: unknown, emailSent: boolean): boolean {
  if (!emailSent) return true;
  if (body && typeof body === "object" && (body as { include_link?: unknown }).include_link === true) {
    return true;
  }
  return false;
}
