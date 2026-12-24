import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  const auth = await requirePermission("jobs.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const sourceJobId = parsePositiveInt(params.id);
  if (!sourceJobId) {
    return NextResponse.json({ error: "Invalid job id." }, { status: 400 });
  }

  const body = (await request.json().catch(() => ({}))) as { title?: unknown; status?: unknown };
  if (body?.status !== undefined && body.status !== "Draft" && body.status !== "Open") {
    return NextResponse.json({ error: 'Clone status must be "Draft" or "Open".' }, { status: 400 });
  }
  const requestedStatus = body?.status === "Open" ? "Open" : "Draft";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const srcRes = await client.query(
      `SELECT j.*
       FROM jobs j
       WHERE j.id = $1 AND ${jobAccessPredicate("j", "$2")}
       LIMIT 1`,
      [sourceJobId, auth.access.user_id],
    );
    if (!srcRes.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job not found or access denied." }, { status: 404 });
    }
    const src = srcRes.rows[0] as Record<string, unknown>;
    const customTitle = typeof body?.title === "string" ? body.title.trim() : "";
    const newTitle = (customTitle || `Copy of ${String(src.title || "Untitled role")}`).slice(0, 200);

    const insRes = await client.query(
      `INSERT INTO jobs (
         title, company, location, status, description, vendor_id,
         open_positions, employment_type, experience_requirement,
         pipeline_wip_limits, created_by_user_id, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9,
         $10::jsonb, $11, NOW(), NOW()
       )
       RETURNING *`,
      [
        newTitle,
        src.company ?? "",
        src.location ?? "",
        requestedStatus,
        src.description ?? null,
        src.vendor_id ?? null,
        src.open_positions ?? 1,
        src.employment_type ?? "Full Time",
        src.experience_requirement ?? null,
        src.pipeline_wip_limits ? JSON.stringify(src.pipeline_wip_limits) : null,
        auth.access.user_id,
      ],
    );
    const clonedJob = insRes.rows[0] as Record<string, unknown>;
    const newJobId = Number(clonedJob.id);

    // Copy optional child configurations safely using savepoints
    const copyStep = async (label: string, sql: string, values: unknown[]) => {
      await client.query(`SAVEPOINT ${label}`);
      try {
        await client.query(sql, values);
        await client.query(`RELEASE SAVEPOINT ${label}`);
      } catch (err: any) {
        await client.query(`ROLLBACK TO SAVEPOINT ${label}`);
        if (err?.code !== "42P01" && err?.code !== "42703") throw err;
      }
    };

    await copyStep(
      "sp_rounds",
      `INSERT INTO job_interview_rounds (job_id, round_key, round_label, round_order, is_final, created_by_user_id)
       SELECT $1, round_key, round_label, round_order, is_final, $3
       FROM job_interview_rounds
       WHERE job_id = $2
       ORDER BY round_order ASC, id ASC`,
      [newJobId, sourceJobId, auth.access.user_id],
    );

    await copyStep(
      "sp_questions",
      `INSERT INTO job_interview_questions (job_id, category, question, reference_answer, sort_order)
       SELECT $1, category, question, reference_answer, sort_order
       FROM job_interview_questions
       WHERE job_id = $2
       ORDER BY sort_order ASC, id ASC`,
      [newJobId, sourceJobId],
    );

    await copyStep(
      "sp_skills",
      `INSERT INTO job_skill_profiles (job_id, must_have_skills, nice_to_have_skills, role_keywords, extraction_mode, updated_at)
       SELECT $1, must_have_skills, nice_to_have_skills, role_keywords, extraction_mode, NOW()
       FROM job_skill_profiles
       WHERE job_id = $2
       ON CONFLICT (job_id) DO NOTHING`,
      [newJobId, sourceJobId],
    );

    await copyStep(
      "sp_scorecard_tpl",
      `INSERT INTO interview_scorecard_templates (job_id, template, updated_by, updated_at)
       SELECT $1, template, $3, NOW()
       FROM interview_scorecard_templates
       WHERE job_id = $2
       ON CONFLICT (job_id) DO NOTHING`,
      [newJobId, sourceJobId, auth.access.user_id],
    );

    await client.query("COMMIT");

    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "job.cloned",
      metadata: { source_job_id: sourceJobId, new_job_id: newJobId, title: newTitle },
    });

    return NextResponse.json({ job: clonedJob }, { status: 201 });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("POST /api/jobs/[id]/clone", err);
    return NextResponse.json({ error: "Failed to clone job." }, { status: 500 });
  } finally {
    client.release();
  }
}
