import fs from "node:fs";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessAiInterview } from "@/lib/aiInterviews/access";
import { getSnapshotStat } from "@/lib/aiInterviews/storage";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const id = parsePositiveInt((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
  const auth = await requirePermission("ai_interviews.review");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!(await canAccessAiInterview(auth.access, id, "view"))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const result = await query(`SELECT snapshot_path,snapshot_mime_type,snapshot_status FROM ai_interviews WHERE id=$1`, [id]);
  const row = result.rows[0];
  if (!row?.snapshot_path || row.snapshot_status !== "CAPTURED") return NextResponse.json({ error: "Interview snapshot is unavailable" }, { status: 404 });
  try {
    const media = await getSnapshotStat(String(row.snapshot_path));
    const download = new URL(request.url).searchParams.get("download") === "1";
    const safeMime = String(row.snapshot_mime_type || "") === "image/jpeg" ? "image/jpeg" : "application/octet-stream";
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "ai_interview.snapshot_viewed",
      metadata: { interview_id: id, download },
    }).catch(() => undefined);
    const stream = fs.createReadStream(media.path);
    return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
      headers: {
        "Content-Type": safeMime,
        "Content-Length": String(media.stat.size),
        "Content-Disposition": `${download || safeMime !== "image/jpeg" ? "attachment" : "inline"}; filename="ai-interview-${id}-candidate.jpg"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Interview snapshot file is unavailable" }, { status: 404 });
  }
}
