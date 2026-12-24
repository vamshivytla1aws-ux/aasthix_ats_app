import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import crypto from "crypto";
import { query } from "@/lib/db";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";
import {
  PRIVATE_CHAT_UPLOAD_DIR,
  mimeCategory,
  sanitizeOriginalFilename,
  verifyChatUploadMagicBytes,
  writeUploadMeta,
} from "@/lib/chat/uploadStorage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const ALLOWED_DOC_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/zip",
  "application/x-rar-compressed",
];
const MIME_TO_ALLOWED_EXT: Record<string, string[]> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/gif": [".gif"],
  "image/webp": [".webp"],
  "application/pdf": [".pdf"],
  "application/msword": [".doc"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.ms-excel": [".xls"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/vnd.ms-powerpoint": [".ppt"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "text/plain": [".txt"],
  "text/csv": [".csv"],
  "application/zip": [".zip"],
  "application/x-rar-compressed": [".rar"],
};
const ALL_ALLOWED = new Set([...ALLOWED_IMAGE_TYPES, ...ALLOWED_DOC_TYPES]);

export async function POST(request: Request) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const rate = checkSlidingRateLimit(`chat-upload:${gate.access.user_id}`, 30, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many uploads. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      );
    }

    const policyRes = await query(
      `SELECT max_file_size_mb, allowed_mime_categories FROM chat_policies ORDER BY id DESC LIMIT 1`
    ).catch(() => ({
      rows: [] as Array<{ max_file_size_mb?: number; allowed_mime_categories?: string[] | null }>,
    }));
    const policy = policyRes.rows?.[0] as
      | { max_file_size_mb?: number; allowed_mime_categories?: string[] | null }
      | undefined;
    const maxMb = Math.min(50, Math.max(1, Number(policy?.max_file_size_mb ?? 10) || 10));
    const maxBytes = maxMb * 1024 * 1024;

    const declaredLen = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes + 1024 * 1024) {
      return NextResponse.json({ error: `File too large (max ${maxMb} MB)` }, { status: 413 });
    }

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file provided" }, { status: 400 });
    if (file.size <= 0) return NextResponse.json({ error: "Empty files are not allowed." }, { status: 400 });
    if (file.size > maxBytes) {
      return NextResponse.json({ error: `File too large (max ${maxMb} MB)` }, { status: 400 });
    }

    const mime = String(file.type || "").toLowerCase().trim();
    if (!ALL_ALLOWED.has(mime)) {
      return NextResponse.json({ error: "File type not allowed." }, { status: 400 });
    }

    const allowedCats = Array.isArray(policy?.allowed_mime_categories)
      ? policy!.allowed_mime_categories.map((c) => String(c || "").toLowerCase())
      : null;
    const cat = mimeCategory(mime);
    if (allowedCats && allowedCats.length > 0 && cat && !allowedCats.includes(cat)) {
      return NextResponse.json({ error: "This file category is disabled by workspace policy." }, { status: 403 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (!verifyChatUploadMagicBytes(buffer, mime)) {
      return NextResponse.json({ error: "File content does not match the declared file type." }, { status: 400 });
    }

    const allowedExts = MIME_TO_ALLOWED_EXT[mime] || [];
    const requestedExt = path.extname(file.name || "").toLowerCase();
    const safeExt = allowedExts.includes(requestedExt) ? requestedExt : allowedExts[0] || ".bin";
    const safeDisplayName = sanitizeOriginalFilename(file.name || `attachment${safeExt}`, safeExt);
    const isImage = ALLOWED_IMAGE_TYPES.includes(mime);

    await mkdir(PRIVATE_CHAT_UPLOAD_DIR, { recursive: true });
    const uniqueName = `${Date.now()}-${crypto.randomBytes(12).toString("hex")}${safeExt}`;
    const normDir = path.resolve(PRIVATE_CHAT_UPLOAD_DIR);
    const filePath = path.resolve(path.join(normDir, uniqueName));
    if (!filePath.startsWith(normDir + path.sep)) {
      return NextResponse.json({ error: "Invalid upload destination." }, { status: 400 });
    }
    await writeFile(filePath, buffer);
    await writeUploadMeta(uniqueName, {
      uploader_id: gate.access.user_id,
      original_name: safeDisplayName,
      mime,
      size: buffer.byteLength,
      created_at: new Date().toISOString(),
    });

    return NextResponse.json({
      url: `/uploads/chat/${uniqueName}`,
      name: safeDisplayName,
      size: buffer.byteLength,
      mime,
      type: isImage ? "image" : "file",
    });
  } catch (error) {
    console.error("chat/upload POST", error);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
