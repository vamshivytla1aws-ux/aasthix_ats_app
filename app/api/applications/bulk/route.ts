import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { isActiveAssignableUser } from "@/lib/applicationVisibility";
import { notifyApplicationsAssigned } from "@/lib/applicationLifecycle";
import { writeAuditLog } from "@/lib/auditLog";
import { recordStageTransition } from "@/lib/recruitmentIntelligence/stageHistory";
import { jobAccessPredicate } from "@/lib/dataScope";

export const runtime = "nodejs";

/**
 * Add multiple candidates to the same job (pipeline) in one request.
 */
export async function POST(request: Request) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await request.json();
    const { candidate_ids, job_id, assigned_recruiter_user_id } = body as {
      candidate_ids?: unknown;
      job_id?: unknown;
      assigned_recruiter_user_id?: unknown;
    };

    const jid = typeof job_id === "number" ? job_id : Number(job_id);
    if (!Number.isFinite(jid) || jid <= 0) {
      return NextResponse.json({ error: "job_id is required" }, { status: 400 });
    }

    const raw = Array.isArray(candidate_ids) ? candidate_ids : [];
    const ids = Array.from(new Set(raw.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)));
    if (ids.length === 0) {
      return NextResponse.json({ error: "candidate_ids must be a non-empty array" }, { status: 400 });
    }
    if (ids.length > 200) {
      return NextResponse.json({ error: "Too many candidates (max 200)" }, { status: 400 });
    }

    const ownerId =
      assigned_recruiter_user_id === null
        ? null
        : assigned_recruiter_user_id !== undefined && String(assigned_recruiter_user_id).trim() !== ""
          ? Number(assigned_recruiter_user_id)
          : Number(user.user_id);
    if (ownerId !== null) {
      const validOwner = await isActiveAssignableUser(ownerId);
      if (!validOwner) {
        return NextResponse.json({ error: "assigned_recruiter_user_id must be an active user" }, { status: 400 });
      }
    }

    const jobCheck = await query(
      `SELECT j.id FROM jobs j WHERE j.id = $1 AND ${jobAccessPredicate("j", "$2")} LIMIT 1`,
      [jid, user.user_id]
    );
    if (jobCheck.rowCount === 0) {
      return NextResponse.json({ error: "Job not found or access denied" }, { status: 404 });
    }

    const result = await query(
      `
      INSERT INTO applications (
        candidate_id,
        job_id,
        stage,
        status,
        updated_at,
        created_by_user_id,
        assigned_recruiter_user_id,
        source,
        current_interview_round_id,
        current_interview_round_order,
        interview_round_status
      )
      SELECT c.id, $1, 'Applied', 'Applied', NOW(), $2, $4, 'bulk', NULL, NULL, 'not_started'
      FROM candidates c
      WHERE c.id = ANY($3::bigint[])
      ON CONFLICT (candidate_id, job_id) DO NOTHING
      RETURNING id, candidate_id
      `,
      [jid, user.user_id, ids, ownerId]
    );

    const createdRows = result.rows as Array<{ id: number; candidate_id: number }>;
    const createdIds = createdRows.map((r) => Number(r.id));

    for (const appId of createdIds) {
      await recordStageTransition({
        applicationId: appId,
        fromStage: null,
        toStage: "Applied",
        changedByUserId: Number(user.user_id),
        source: "applications_bulk",
      });
    }

    if (createdIds.length > 0) {
      await writeAuditLog({
        actorUserId: Number(user.user_id),
        action: "application.bulk_created",
        metadata: {
          job_id: jid,
          application_ids: createdIds,
          owner_id: ownerId,
          skipped_count: ids.length - createdIds.length,
        },
      });
      if (ownerId !== null) {
        await notifyApplicationsAssigned({
          applicationIds: createdIds,
          assigneeUserId: ownerId,
          actorUserId: Number(user.user_id),
        });
      }
    }

    return NextResponse.json({
      ok: true,
      job_id: jid,
      created_or_touched: createdRows.length,
      skipped_existing: Math.max(0, ids.length - createdRows.length),
      rows: createdRows,
    });
  } catch (error) {
    console.error("applications/bulk POST", error);
    return NextResponse.json({ error: "Failed to add applications" }, { status: 500 });
  }
}
