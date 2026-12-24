import { NextResponse } from "next/server";
import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";
import path from "path";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import {
  isSafeChatFilename,
  resolveExistingChatUploadPath,
  sanitizeOriginalFilename,
} from "@/lib/chat/uploadStorage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".zip": "application/zip",
  ".rar": "application/x-rar-compressed",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

// Only static raster images are served inline; PDFs/Office/archives download as attachments.
const INLINE_SAFE_EXTS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);

function buildContentDisposition(disposition: "inline" | "attachment", displayName: string): string {
  const asciiFallback = displayName
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(displayName).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export async function GET(
  request: Request,
  { params }: { params: { filename: string } }
) {
  try {
    const auth = await requirePermission("chat.view");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const filename = String(params.filename || "");
    if (!filename || !isSafeChatFilename(filename)) {
      return NextResponse.json({ error: "Invalid file name" }, { status: 400 });
    }

    const dbRes = await query(
      `SELECT m.attachment_name
       FROM messages m
       JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
       WHERE m.attachment_url = $1
         AND cm.user_id = $2
         AND m.deleted_at IS NULL
       ORDER BY m.id DESC
       LIMIT 1`,
      [`/uploads/chat/${filename}`, auth.access.user_id]
    );
    if (!dbRes.rowCount) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }
    const originalName = String(
      (dbRes.rows?.[0] as { attachment_name?: string } | undefined)?.attachment_name || ""
    ).trim();

    const resolvedPath = await resolveExistingChatUploadPath(filename);
    if (!resolvedPath) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }
    const fileStat = await stat(resolvedPath);
    const ext = path.extname(filename).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || "application/octet-stream";

    const urlObj = new URL(request.url);
    const wantsDownload = urlObj.searchParams.get("download") === "1";

    const displayName = sanitizeOriginalFilename(originalName || filename, ext);
    const disposition = wantsDownload || !INLINE_SAFE_EXTS.has(ext) ? "attachment" : "inline";

    const stream = Readable.toWeb(createReadStream(resolvedPath)) as ReadableStream;
    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(fileStat.size),
        "Content-Disposition": buildContentDisposition(disposition, displayName),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }
    console.error("chat attachment GET", error);
    return NextResponse.json({ error: "Failed to load attachment" }, { status: 500 });
  }
}
