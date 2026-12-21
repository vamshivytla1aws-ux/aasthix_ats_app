import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CHAT_UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "chat");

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

const INLINE_SAFE_EXTS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".pdf"]);

function isSafeFilename(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(value);
}

function sanitizeDisplayFilename(raw: string, ext: string): string {
  const base = path.basename(raw).replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").trim();
  const cleaned = base.replace(/\s+/g, " ").slice(0, 180);
  if (!cleaned || cleaned === "." || cleaned === "..") return `attachment${ext}`;
  if (ext && !cleaned.toLowerCase().endsWith(ext.toLowerCase())) {
    return `${cleaned}${ext}`;
  }
  return cleaned;
}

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
    if (!filename || !isSafeFilename(filename)) {
      return NextResponse.json({ error: "Invalid file name" }, { status: 400 });
    }

    const filePath = path.join(CHAT_UPLOAD_DIR, filename);
    const normalizedDir = path.resolve(CHAT_UPLOAD_DIR);
    const normalizedPath = path.resolve(filePath);
    if (!normalizedPath.startsWith(normalizedDir + path.sep)) {
      return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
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

    const fileBuffer = await readFile(normalizedPath);
    const ext = path.extname(filename).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || "application/octet-stream";

    const urlObj = new URL(request.url);
    const wantsDownload = urlObj.searchParams.get("download") === "1";
    const queryName = urlObj.searchParams.get("name")?.trim() || "";

    const displayName = sanitizeDisplayFilename(originalName || queryName || filename, ext);
    const disposition = wantsDownload || !INLINE_SAFE_EXTS.has(ext) ? "attachment" : "inline";

    return new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(fileBuffer.byteLength),
        "Content-Disposition": buildContentDisposition(disposition, displayName),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, max-age=3600",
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
