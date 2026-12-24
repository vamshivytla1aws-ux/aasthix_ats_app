import path from "path";
import { readFile, writeFile, access } from "fs/promises";
import { constants } from "fs";
import { detectImageMimeFromMagicBytes } from "@/lib/security";

export const PRIVATE_CHAT_UPLOAD_DIR = process.env.CHAT_UPLOAD_DIR?.trim()
  ? path.resolve(process.env.CHAT_UPLOAD_DIR.trim())
  : path.join(process.cwd(), ".private-uploads", "chat");

export const LEGACY_PUBLIC_CHAT_UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "chat");

export type UploadSidecarMeta = {
  uploader_id: number;
  original_name: string;
  mime: string;
  size: number;
  created_at: string;
};

export function isSafeChatFilename(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(value) && value !== "." && value !== "..";
}

export function sanitizeOriginalFilename(raw: string, ext: string): string {
  const base = path.basename(raw || "").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").trim();
  const cleaned = base.replace(/\s+/g, " ").slice(0, 180);
  if (!cleaned || cleaned === "." || cleaned === "..") return `attachment${ext}`;
  if (ext && !cleaned.toLowerCase().endsWith(ext.toLowerCase())) {
    return `${cleaned}${ext}`;
  }
  return cleaned;
}

export function mimeCategory(mime: string): "image" | "document" | "archive" | "text" | null {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf" || mime.includes("word") || mime.includes("excel") || mime.includes("sheet") || mime.includes("powerpoint") || mime.includes("presentation")) {
    return "document";
  }
  if (mime === "application/zip" || mime === "application/x-rar-compressed") return "archive";
  if (mime === "text/plain" || mime === "text/csv") return "text";
  return null;
}

/**
 * Validates file content magic bytes against the declared MIME type so
 * arbitrary executables or HTML payloads cannot masquerade as PDFs/Office docs/archives.
 */
export function verifyChatUploadMagicBytes(buf: Buffer, declaredMime: string): boolean {
  if (buf.length === 0) return false;

  if (declaredMime.startsWith("image/")) {
    const detected = detectImageMimeFromMagicBytes(buf);
    return Boolean(detected && detected === declaredMime);
  }

  if (declaredMime === "application/pdf") {
    return buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
  }

  // OOXML (.docx, .xlsx, .pptx) and .zip all start with PK\x03\x04 (or PK\x05\x06 / PK\x07\x08)
  if (
    declaredMime === "application/zip" ||
    declaredMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    declaredMime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    declaredMime === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    return (
      buf.length >= 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)
    );
  }

  // Legacy OLE2 Compound File (.doc, .xls, .ppt)
  if (
    declaredMime === "application/msword" ||
    declaredMime === "application/vnd.ms-excel" ||
    declaredMime === "application/vnd.ms-powerpoint"
  ) {
    return (
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0 &&
      buf[4] === 0xa1 &&
      buf[5] === 0xb1 &&
      buf[6] === 0x1a &&
      buf[7] === 0xe1
    );
  }

  // RAR (v4/v5)
  if (declaredMime === "application/x-rar-compressed") {
    return (
      buf.length >= 6 &&
      buf[0] === 0x52 &&
      buf[1] === 0x61 &&
      buf[2] === 0x72 &&
      buf[3] === 0x21 &&
      buf[4] === 0x1a &&
      buf[5] === 0x07
    );
  }

  // Plain text / CSV: reject binary NUL bytes
  if (declaredMime === "text/plain" || declaredMime === "text/csv") {
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    return !sample.includes(0x00);
  }

  return false;
}

export async function writeUploadMeta(filename: string, meta: UploadSidecarMeta): Promise<void> {
  const dir = path.resolve(PRIVATE_CHAT_UPLOAD_DIR);
  const metaPath = path.resolve(path.join(dir, `${filename}.meta.json`));
  if (!metaPath.startsWith(dir + path.sep)) return;
  await writeFile(metaPath, JSON.stringify(meta), "utf8");
}

export async function readUploadMeta(filename: string): Promise<UploadSidecarMeta | null> {
  if (!isSafeChatFilename(filename)) return null;
  const dir = path.resolve(PRIVATE_CHAT_UPLOAD_DIR);
  const metaPath = path.resolve(path.join(dir, `${filename}.meta.json`));
  if (!metaPath.startsWith(dir + path.sep)) return null;
  try {
    const raw = await readFile(metaPath, "utf8");
    const parsed = JSON.parse(raw) as UploadSidecarMeta;
    if (!Number.isInteger(parsed?.uploader_id) || parsed.uploader_id <= 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function resolveExistingChatUploadPath(filename: string): Promise<string | null> {
  if (!isSafeChatFilename(filename)) return null;
  for (const base of [PRIVATE_CHAT_UPLOAD_DIR, LEGACY_PUBLIC_CHAT_UPLOAD_DIR]) {
    const normDir = path.resolve(base);
    const normPath = path.resolve(path.join(normDir, filename));
    if (!normPath.startsWith(normDir + path.sep)) continue;
    try {
      await access(normPath, constants.R_OK);
      return normPath;
    } catch {
      continue;
    }
  }
  return null;
}

export function extractChatUploadFilename(attachmentUrl: string | null | undefined): string | null {
  if (!attachmentUrl || !attachmentUrl.startsWith("/uploads/chat/")) return null;
  const filename = attachmentUrl.slice("/uploads/chat/".length);
  return isSafeChatFilename(filename) ? filename : null;
}

export function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
