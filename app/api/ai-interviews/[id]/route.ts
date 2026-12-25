import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessAiInterview } from "@/lib/aiInterviews/access";
import { requireAiInterviewEnabled } from "@/lib/aiInterviews/config";
import { noStoreJson } from "@/lib/aiInterviews/security";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAFE_INTERVIEW_COLUMNS = `
  id, job_id, candidate_id, application_id, created_by_user_id, status, title, instructions,
  difficulty, skills_json, question_count, duration_minutes, expires_at, started_at, completed_at,
  overall_score, integrity_risk, ai_recommendation, recruiter_decision, recruiter_comments,
  video_status, transcription_status, evaluation_status, interview_mode, created_at, updated_at
`;

async function authorize(
  id: number,
  permission:
    "ai_interviews.view" | "ai_interviews.update" | "ai_interviews.cancel",
  mode: "view" | "edit" = "edit",
) {
  const auth = await requirePermission(permission);
  if (!auth.ok) return auth;
  if (!(await canAccessAiInterview(auth.access, id, mode)))
    return { ok: false as const, status: 403, error: "Forbidden" };
  return auth;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireAiInterviewEnabled();
    const id = parsePositiveInt((await context.params).id);
    if (!id)
      return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
    const auth = await authorize(id, "ai_interviews.view", "view");
    if (!auth.ok)
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    const canEdit = await canAccessAiInterview(auth.access, id, "edit");
    const [interview, questions, recruiterQuestions, events] = await Promise.all([
      query(
        `SELECT ai.*, c.full_name AS candidate_name,c.email AS candidate_email,c.phone AS candidate_phone,c.resume_text,
                    j.title AS job_title,j.description AS job_description,j.experience_requirement,
                    u.full_name AS created_by_name
               FROM ai_interviews ai JOIN candidates c ON c.id=ai.candidate_id JOIN jobs j ON j.id=ai.job_id
               JOIN users u ON u.id=ai.created_by_user_id WHERE ai.id=$1`,
        [id],
      ),
      query(
        `SELECT * FROM ai_interview_questions WHERE interview_id=$1 ORDER BY order_number,id`,
        [id],
      ),
      query(
        `SELECT id,sort_order AS order_number,question_text,skill_name,difficulty,expected_signals_json AS expected_points_json,scoring_rubric_json,max_score,required
         FROM ai_interview_recruiter_questions WHERE interview_id=$1 ORDER BY sort_order,id`,
        [id],
      ),
      query(
        `SELECT * FROM ai_interview_events WHERE interview_id=$1 ORDER BY occurred_at DESC LIMIT 100`,
        [id],
      ),
    ]);
    if (!interview.rowCount)
      return NextResponse.json(
        { error: "AI interview not found" },
        { status: 404 },
      );
    const { secure_token_hash: _tokenHash, recording_path: _recPath, ...safeInterview } =
      interview.rows[0] as Record<string, unknown>;
    void _tokenHash;
    void _recPath;
    return noStoreJson({
      interview: safeInterview,
      questions: questions.rows,
      recruiter_questions: recruiterQuestions.rows,
      events: events.rows,
      capabilities: {
        can_create: canEdit && auth.access.permissions["ai_interviews.create"] === true,
        can_update: canEdit && auth.access.permissions["ai_interviews.update"] === true,
        can_cancel: canEdit && auth.access.permissions["ai_interviews.cancel"] === true,
        can_review: auth.access.permissions["ai_interviews.review"] === true,
        can_delete: canEdit && auth.access.permissions["ai_interviews.delete"] === true,
        can_delete_recording:
          canEdit && auth.access.permissions["ai_interviews.delete_recording"] === true,
      },
    });
  } catch (error) {
    if (typeof error === "object" && error && "status" in error && Number((error as { status?: unknown }).status) === 404) {
      return NextResponse.json({ error: "AI Interviews are disabled." }, { status: 404 });
    }
    console.error("[ai-interviews] detail", error);
    return NextResponse.json(
      { error: "Failed to load AI interview" },
      { status: 500 },
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const id = parsePositiveInt((await context.params).id);
  if (!id)
    return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
  const auth = await authorize(id, "ai_interviews.update");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = await request.json().catch(() => null);
  const decision =
    body?.recruiter_decision == null || body?.recruiter_decision === ""
      ? null
      : String(body.recruiter_decision).toUpperCase();
  if (decision) {
    if (auth.access.permissions["ai_interviews.review"] !== true) {
      return NextResponse.json(
        { error: "Forbidden: ai_interviews.review permission required for recruiter decision" },
        { status: 403 },
      );
    }
    if (
      !["PROCEED", "HOLD", "REJECT", "SCHEDULE_HUMAN_INTERVIEW"].includes(
        decision,
      )
    ) {
      return NextResponse.json(
        { error: "Invalid recruiter decision" },
        { status: 400 },
      );
    }
  }
  const title = body?.title == null ? null : String(body.title).trim();
  if (title !== null && (!title || title.length > 200)) {
    return NextResponse.json({ error: "Title must be between 1 and 200 characters" }, { status: 400 });
  }
  const instructions = body?.instructions === undefined ? null : (body.instructions == null ? "" : String(body.instructions));
  if (instructions !== null && instructions.length > 5000) {
    return NextResponse.json({ error: "Instructions must be 5000 characters or fewer" }, { status: 400 });
  }
  const recruiterComments = body?.recruiter_comments === undefined ? null : (body.recruiter_comments == null ? "" : String(body.recruiter_comments));
  if (recruiterComments !== null && recruiterComments.length > 5000) {
    return NextResponse.json({ error: "Recruiter comments must be 5000 characters or fewer" }, { status: 400 });
  }
  let expiresAt: string | null = null;
  if (body?.expires_at != null && body?.expires_at !== "") {
    const parsedDate = new Date(String(body.expires_at));
    if (!Number.isFinite(parsedDate.getTime())) {
      return NextResponse.json({ error: "Invalid expires_at timestamp" }, { status: 400 });
    }
    expiresAt = parsedDate.toISOString();
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (decision) {
      const statusCheck = await client.query(`SELECT status FROM ai_interviews WHERE id=$1 FOR UPDATE`, [id]);
      if (!statusCheck.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "AI interview not found" }, { status: 404 });
      }
      if (statusCheck.rows[0].status !== "COMPLETED") {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "A recruiter decision can only be saved after the interview is completed" },
          { status: 409 },
        );
      }
    }
    const result = await client.query(
      `UPDATE ai_interviews SET
         title=COALESCE($2,title), instructions=COALESCE($3,instructions), expires_at=COALESCE($4::timestamptz,expires_at),
         recruiter_decision=COALESCE($5,recruiter_decision), recruiter_comments=COALESCE($6,recruiter_comments), updated_at=NOW()
       WHERE id=$1 RETURNING ${SAFE_INTERVIEW_COLUMNS}`,
      [
        id,
        title,
        instructions,
        expiresAt,
        decision,
        recruiterComments,
      ],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "AI interview not found" }, { status: 404 });
    }
    await client.query(
      `INSERT INTO ai_interview_audit_events (interview_id,actor_user_id,event_type,metadata_json) VALUES ($1,$2,'UPDATED',$3::jsonb)`,
      [id, auth.access.user_id, JSON.stringify({ decision })],
    );
    await client.query("COMMIT");
    return noStoreJson({ interview: result.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const id = parsePositiveInt((await context.params).id);
  if (!id)
    return NextResponse.json({ error: "Invalid identifier" }, { status: 400 });
  const auth = await authorize(id, "ai_interviews.cancel");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE ai_interviews SET status='CANCELLED',token_revoked_at=NOW(),updated_at=NOW()
        WHERE id=$1 AND status NOT IN ('COMPLETED','CANCELLED','EXPIRED') RETURNING id,status`,
      [id],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Interview cannot be cancelled in its current status" },
        { status: 409 },
      );
    }
    await client.query(
      `INSERT INTO ai_interview_audit_events (interview_id,actor_user_id,event_type) VALUES ($1,$2,'CANCELLED')`,
      [id, auth.access.user_id],
    );
    await client.query("COMMIT");
    return NextResponse.json({ interview: result.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
