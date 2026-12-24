import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate, jobAccessPredicate, jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";

const STAGES = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] as const;
type Stage = (typeof STAGES)[number];

function isStage(v: unknown): v is Stage {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v);
}

/** GET: candidates for this job ordered for shortlist (AI rerank > No-AI rank > score). */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("jobs.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const jobId = parsePositiveInt(params.id);
    if (!jobId) return NextResponse.json({ error: "Invalid job id" }, { status: 400 });

    const jobCheck = await query(
      `SELECT 1 FROM jobs j WHERE j.id = $1 AND ${jobAccessPredicate("j", "$2")} LIMIT 1`,
      [jobId, auth.access.user_id]
    );
    if (jobCheck.rowCount === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    let res;
    try {
      res = await query(
        `
        SELECT
          m.candidate_id,
          m.match_score_no_ai,
          m.no_ai_rank,
          m.ai_rerank_rank,
          m.ai_rerank_score,
          m.ai_rerank_decision,
          m.ai_rerank_reason
        FROM candidate_job_matches m
        JOIN candidates c ON c.id = m.candidate_id
        WHERE m.job_id = $1
          AND ${candidateAccessPredicate("c", "$2")}
        ORDER BY
          m.ai_rerank_rank ASC NULLS LAST,
          m.no_ai_rank ASC NULLS LAST,
          m.match_score_no_ai DESC NULLS LAST
        LIMIT 200
        `,
        [jobId, auth.access.user_id]
      );
    } catch (e: unknown) {
      const code = e && typeof e === "object" && "code" in e ? (e as { code?: string }).code : undefined;
      if (code !== "42703") throw e;
      res = await query(
        `
        SELECT
          m.candidate_id,
          m.match_score_no_ai,
          NULL::int AS no_ai_rank,
          NULL::int AS ai_rerank_rank,
          NULL::int AS ai_rerank_score,
          NULL::text AS ai_rerank_decision,
          NULL::text AS ai_rerank_reason
        FROM candidate_job_matches m
        JOIN candidates c ON c.id = m.candidate_id
        WHERE m.job_id = $1
          AND ${candidateAccessPredicate("c", "$2")}
        ORDER BY m.match_score_no_ai DESC NULLS LAST
        LIMIT 200
        `,
        [jobId, auth.access.user_id]
      );
    }

    return NextResponse.json({ job_id: jobId, candidates: res.rows });
  } catch (error) {
    console.error("shortlist GET", error);
    return NextResponse.json({ error: "Failed to load shortlist order" }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const client = await pool.connect();
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const jobId = parsePositiveInt(params.id);
    if (!jobId) return NextResponse.json({ error: "Invalid job id" }, { status: 400 });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const rawIds = Array.isArray((body as { candidate_ids?: unknown }).candidate_ids)
      ? (body as { candidate_ids: unknown[] }).candidate_ids
      : [];
    const ids = Array.from(
      new Set(rawIds.map((x) => parsePositiveInt(x)).filter((n): n is number => n !== null))
    );
    if (ids.length === 0) return NextResponse.json({ error: "candidate_ids required" }, { status: 400 });
    if (ids.length > 50) return NextResponse.json({ error: "Max 50 candidates per request" }, { status: 400 });

    const rawStage = (body as { stage?: unknown }).stage;
    if (rawStage !== undefined && !isStage(rawStage)) {
      return NextResponse.json({ error: "Invalid stage" }, { status: 400 });
    }
    const stage: Stage = rawStage && isStage(rawStage) ? rawStage : "Screening";

    const jobOk = await client.query(
      `SELECT 1 FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1`,
      [jobId, user.user_id]
    );
    if (jobOk.rowCount === 0) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    await client.query("BEGIN");
    const accessibleRes = await client.query(
      `SELECT id FROM candidates c WHERE c.id = ANY($1::bigint[]) AND ${candidateAccessPredicate("c", "$2")}`,
      [ids, user.user_id]
    );
    const allowedIds = accessibleRes.rows.map((r: { id: number | string }) => Number(r.id));
    const skippedUnauthorized = ids.length - allowedIds.length;

    let created = 0;
    let skippedExisting = 0;
    for (const cid of allowedIds) {
      const ins = await client.query(
        `INSERT INTO applications (
           candidate_id,
           job_id,
           stage,
           status,
           updated_at,
           created_by_user_id,
           assigned_recruiter_user_id,
           current_interview_round_id,
           current_interview_round_order,
           interview_round_status
         )
         VALUES (
           $1,
           $2,
           $3,
           $3,
           NOW(),
           $4,
           $4,
           NULL,
           NULL,
           CASE WHEN $3 = 'Interview' THEN NULL ELSE 'not_started' END
         )
         ON CONFLICT (candidate_id, job_id) DO NOTHING
         RETURNING id`,
        [cid, jobId, stage, user.user_id]
      );
      if (ins.rowCount && ins.rowCount > 0) {
        created += 1;
        await client.query(
          `UPDATE candidate_job_matches
           SET already_applied = TRUE, application_stage = $3, computed_at = NOW()
           WHERE job_id = $1 AND candidate_id = $2`,
          [jobId, cid, stage]
        ).catch((e: { code?: string }) => {
          if (e?.code !== "42P01" && e?.code !== "42703") throw e;
        });
      } else {
        skippedExisting += 1;
      }
    }

    await client.query("COMMIT");

    if (created > 0) {
      await writeAuditLog({
        actorUserId: user.user_id,
        action: "application.bulk_created",
        metadata: { job_id: jobId, stage, created, skipped_existing: skippedExisting, source: "shortlist" },
      });
    }

    return NextResponse.json({
      ok: true,
      shortlisted: created,
      skipped_existing: skippedExisting,
      skipped_unauthorized: skippedUnauthorized,
      stage,
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("shortlist", error);
    return NextResponse.json({ error: "Failed to shortlist" }, { status: 500 });
  } finally {
    client.release();
  }
}
