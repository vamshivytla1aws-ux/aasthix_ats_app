import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessAiInterview } from "@/lib/aiInterviews/access";
import { deleteInterviewMedia } from "@/lib/aiInterviews/storage";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const id = parsePositiveInt((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
  const auth = await requirePermission("ai_interviews.delete");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!(await canAccessAiInterview(auth.access, id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const client = await pool.connect();
  let recordingPath: string | null = null;
  let snapshotPath: string | null = null;
  let desktopSnapshotPaths: string[] = [];
  let incidentSnapshotPaths: string[] = [];
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      `SELECT recording_path, snapshot_path, candidate_id, job_id, status FROM ai_interviews WHERE id=$1 FOR UPDATE`,
      [id]
    );
    if (!existing.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "AI interview not found" }, { status: 404 });
    }
    const row = existing.rows[0];
    recordingPath = row.recording_path ? String(row.recording_path) : null;
    snapshotPath = row.snapshot_path ? String(row.snapshot_path) : null;
    const desktopRows = await client.query(
      `SELECT snapshot_path FROM ai_interview_desktop_snapshots WHERE interview_id=$1`,
      [id]
    ).catch(() => ({ rows: [] as Array<{ snapshot_path: string }> }));
    const incidentRows = await client.query(
      `SELECT snapshot_path FROM ai_interview_incident_snapshots WHERE interview_id=$1`,
      [id]
    ).catch(() => ({ rows: [] as Array<{ snapshot_path: string }> }));
    desktopSnapshotPaths = desktopRows.rows.map((r) => String(r.snapshot_path)).filter(Boolean);
    incidentSnapshotPaths = incidentRows.rows.map((r) => String(r.snapshot_path)).filter(Boolean);

    const removed = await client.query(`DELETE FROM ai_interviews WHERE id=$1 RETURNING id`, [id]);
    if (!removed.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "AI interview could not be deleted" }, { status: 409 });
    }
    await client.query("COMMIT");
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "ai_interview.deleted",
      metadata: {
        interview_id: id,
        candidate_id: row.candidate_id,
        job_id: row.job_id,
        previous_status: row.status,
      },
    }).catch(() => undefined);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await deleteInterviewMedia({
    interviewId: id,
    recordingPath,
    snapshotPath,
    desktopSnapshotPaths,
    incidentSnapshotPaths,
  });
  return NextResponse.json({ deleted: true });
}
