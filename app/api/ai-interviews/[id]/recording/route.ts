import fs from "node:fs";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessAiInterview } from "@/lib/aiInterviews/access";
import { getRecordingStat } from "@/lib/aiInterviews/storage";
import { normalizeRecordingMimeType } from "@/lib/aiInterviews/security";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const id = parsePositiveInt((await context.params).id);
  if (!id)
    return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
  const auth = await requirePermission("ai_interviews.review");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!(await canAccessAiInterview(auth.access, id, "view")))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const result = await query(
    `SELECT ai.recording_path,ai.recording_mime_type,ai.video_status,c.full_name AS candidate_name,j.title AS job_title
    FROM ai_interviews ai JOIN candidates c ON c.id=ai.candidate_id JOIN jobs j ON j.id=ai.job_id WHERE ai.id=$1`,
    [id],
  );
  const row = result.rows[0];
  if (!row?.recording_path || row.video_status !== "UPLOADED")
    return NextResponse.json(
      { error: "Recording is unavailable" },
      { status: 404 },
    );
  try {
    const media = await getRecordingStat(String(row.recording_path));
    const size = media.stat.size;
    if (size <= 0) {
      return NextResponse.json(
        { error: "Recording file is empty" },
        { status: 404 },
      );
    }
    const download = new URL(request.url).searchParams.get("download") === "1";
    const safeMime = normalizeRecordingMimeType(row.recording_mime_type);
    const contentType = safeMime || "application/octet-stream";
    const forceAttachment = download || !safeMime;
    const range = forceAttachment ? null : request.headers.get("range");
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match || (match[1] === "" && match[2] === "")) {
        return new NextResponse(null, {
          status: 416,
          headers: {
            "Content-Range": `bytes */${size}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (match[1] === "") {
        const suffixLength = Number(match[2]);
        if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
          return new NextResponse(null, {
            status: 416,
            headers: {
              "Content-Range": `bytes */${size}`,
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
        start = Math.max(0, size - suffixLength);
      } else {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      }
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) {
        return new NextResponse(null, {
          status: 416,
          headers: {
            "Content-Range": `bytes */${size}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      status = 206;
    }
    if (!range || start === 0) {
      await writeAuditLog({
        actorUserId: auth.access.user_id,
        action: download ? "ai_interview.recording_downloaded" : "ai_interview.recording_viewed",
        metadata: { interview_id: id },
      }).catch(() => undefined);
    }
    const stream = fs.createReadStream(media.path, { start, end });
    const ext = contentType.includes("mp4") ? "mp4" : "webm";
    return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
      status,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        ...(status === 206
          ? { "Content-Range": `bytes ${start}-${end}/${size}` }
          : {}),
        "Cache-Control": "private, no-store",
        ...(forceAttachment
          ? {
              "Content-Disposition": `attachment; filename="${
                `${row.candidate_name}-${row.job_title}-ai-interview`
                  .replace(/[^a-z0-9._-]+/gi, "-")
                  .replace(/^-+|-+$/g, "")
                  .slice(0, 120) || `ai-interview-${id}`
              }.${ext}"`,
            }
          : {}),
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Recording file is unavailable" },
      { status: 404 },
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const id = parsePositiveInt((await context.params).id);
  if (!id)
    return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
  const auth = await requirePermission("ai_interviews.delete_recording");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!(await canAccessAiInterview(auth.access, id)))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const client = await pool.connect();
  let recordingPath: string | null = null;
  let reclaimedBytes = 0;
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT recording_path,recording_size,video_status FROM ai_interviews WHERE id=$1 FOR UPDATE`,
      [id],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "AI interview not found" },
        { status: 404 },
      );
    }
    recordingPath = result.rows[0]?.recording_path ? String(result.rows[0].recording_path) : null;
    reclaimedBytes = Number(result.rows[0]?.recording_size || 0);
    await client.query(
      `UPDATE ai_interviews SET video_status='DELETED_BY_RECRUITER',recording_path=NULL,recording_size=NULL,
      recording_mime_type=NULL,recording_duration_seconds=NULL,updated_at=NOW() WHERE id=$1`,
      [id],
    );
    await client.query(
      `INSERT INTO ai_interview_audit_events (interview_id,actor_user_id,event_type,metadata_json) VALUES ($1,$2,'RECORDING_DELETED',$3::jsonb)`,
      [
        id,
        auth.access.user_id,
        JSON.stringify({
          reclaimed_bytes: reclaimedBytes,
          already_missing: !recordingPath,
        }),
      ],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  if (recordingPath) {
    try {
      const { path: safePath } = await getRecordingStat(recordingPath);
      await fs.promises.rm(safePath, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.error("[ai-interviews] recording file delete failed", error);
      }
    }
  }
  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "ai_interview.recording_deleted",
    metadata: { interview_id: id, reclaimed_bytes: reclaimedBytes },
  }).catch(() => undefined);
  return NextResponse.json({ deleted: true, reclaimed_bytes: reclaimedBytes });
}
