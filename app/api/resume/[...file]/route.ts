import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { query } from "@/lib/db";
import { contentTypeFromStoredResume } from "@/lib/resumeStorage";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: { file: string[] } }
) {
  try {
    const auth = await requirePermission("candidates.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const parts = params.file || [];
    if (parts.length === 0) {
      return NextResponse.json({ error: "File path is required" }, { status: 400 });
    }

    // Prevent path traversal.
    if (parts.some((p) => p.includes("..") || p.includes("/") || p.includes("\\"))) {
      return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
    }

    const storedUrl = `/uploads/resumes/${parts.join("/")}`;
    // Enforce candidate access scope before reading disk or DB blob
    const scopeRes = await query(
      `SELECT c.id, c.resume_blob, c.resume_file_name, c.resume_file_type
       FROM candidates c
       WHERE c.resume_url = $1 AND ${candidateAccessPredicate("c", "$2")}
       ORDER BY c.updated_at DESC NULLS LAST, c.id DESC
       LIMIT 1`,
      [storedUrl, user.user_id]
    );
    const scopedRow = scopeRes.rows[0] as
      | { id: number; resume_blob: Buffer | null; resume_file_name: string | null; resume_file_type: string | null }
      | undefined;
    if (!scopedRow) {
      return NextResponse.json({ error: "Resume not found" }, { status: 404 });
    }

    const baseDir = path.join(process.cwd(), "public", "uploads", "resumes");
    const absolutePath = path.join(baseDir, ...parts);

    const normalizedBase = path.normalize(baseDir + path.sep);
    const normalizedTarget = path.normalize(absolutePath);
    if (!normalizedTarget.startsWith(normalizedBase)) {
      return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
    }

    let fileBuffer: Buffer;
    try {
      fileBuffer = await fs.readFile(absolutePath);
    } catch {
      if (!scopedRow.resume_blob || !Buffer.isBuffer(scopedRow.resume_blob)) {
        return NextResponse.json({ error: "Resume not found" }, { status: 404 });
      }
      const fileName = scopedRow.resume_file_name?.trim() || path.basename(absolutePath);
      return new NextResponse(new Uint8Array(scopedRow.resume_blob), {
        status: 200,
        headers: {
          "Content-Type": contentTypeFromStoredResume(scopedRow.resume_file_name, scopedRow.resume_file_type, storedUrl),
          "Content-Disposition": `inline; filename="${fileName.replace(/["\r\n]/g, "")}"`,
          "Cache-Control": "private, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const fileName = path.basename(absolutePath);
    return new NextResponse(new Uint8Array(fileBuffer), {
      status: 200,
      headers: {
        "Content-Type": contentTypeFromStoredResume(fileName, null, absolutePath),
        "Content-Disposition": `inline; filename="${fileName.replace(/["\r\n]/g, "")}"`,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Error serving resume preview", error);
    return NextResponse.json({ error: "Failed to load resume" }, { status: 500 });
  }
}
