import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { extractTextFromDocxBuffer } from "@/lib/jdDocxImport";

export const runtime = "nodejs";

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_CHARS = 500_000;
const ALLOWED_DOCX_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/octet-stream",
  "application/zip",
]);

function isZipMagicHeader(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
}

export async function POST(request: Request) {
  const auth = await requirePermission("jobs.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "file is required" }, { status: 400 });
    }
    const lowerName = (file.name || "").trim().toLowerCase();
    if (!lowerName.endsWith(".docx")) {
      return NextResponse.json({ error: "Please upload a .docx file." }, { status: 400 });
    }
    const mime = (file.type || "").trim().toLowerCase();
    if (mime && !ALLOWED_DOCX_MIMES.has(mime)) {
      return NextResponse.json({ error: "Unsupported file type. Please upload a valid .docx file." }, { status: 400 });
    }
    if (file.size <= 0) {
      return NextResponse.json({ error: "The uploaded file is empty." }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: "File is too large. Please upload files under 12MB." }, { status: 400 });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    if (!isZipMagicHeader(bytes)) {
      return NextResponse.json({ error: "Invalid .docx file content." }, { status: 400 });
    }

    let text = await extractTextFromDocxBuffer(bytes);
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS);
    }
    if (!text.trim()) {
      return NextResponse.json(
        { error: "No text could be extracted from this document. Try saving the file as .docx again or paste the text." },
        { status: 422 }
      );
    }

    return NextResponse.json({ text });
  } catch (error: unknown) {
    console.error("import-jd-docx", error);
    return NextResponse.json({ error: "Failed to read document. Ensure it is a valid .docx file." }, { status: 500 });
  }
}
