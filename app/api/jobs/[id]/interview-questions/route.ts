import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import {
  buildInterviewQuestionSet,
  QUESTION_CATEGORIES,
  type QuestionCategory,
} from "@/lib/jobs/interviewQuestionGen";

type QuestionPayload = {
  id?: number | null;
  category: QuestionCategory;
  question: string;
  reference_answer?: string | null;
  sort_order?: number;
};

/**
 * Upsert questions by id / (category, question) instead of blind DELETE-all,
 * so `application_interview_question_feedback` rows linked to existing questions
 * are preserved whenever possible.
 */
async function saveQuestionsPreservingFeedback(jobId: number, questions: QuestionPayload[]) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existingRes = await client.query(
      `SELECT q.id, q.category, q.question,
              EXISTS (SELECT 1 FROM application_interview_question_feedback f WHERE f.question_id = q.id) AS has_feedback
       FROM job_interview_questions q
       WHERE q.job_id = $1`,
      [jobId]
    );
    const existingRows = existingRes.rows as Array<{
      id: number | string;
      category: string;
      question: string;
      has_feedback: boolean;
    }>;
    const existingById = new Map(existingRows.map((r) => [Number(r.id), r]));
    const existingByKey = new Map(
      existingRows.map((r) => [`${r.category}::${r.question.trim().toLowerCase()}`, Number(r.id)])
    );

    const keptIds = new Set<number>();

    for (let i = 0; i < questions.length; i += 1) {
      const q = questions[i];
      const sortOrder = Number.isInteger(q.sort_order) && (q.sort_order as number) > 0 ? (q.sort_order as number) : i + 1;
      const key = `${q.category}::${q.question.trim().toLowerCase()}`;
      const matchId =
        q.id && existingById.has(Number(q.id)) && !keptIds.has(Number(q.id))
          ? Number(q.id)
          : existingByKey.has(key) && !keptIds.has(existingByKey.get(key)!)
            ? existingByKey.get(key)!
            : null;

      if (matchId !== null) {
        await client.query(
          `UPDATE job_interview_questions
           SET category = $2, question = $3, sort_order = $4, reference_answer = $5
           WHERE id = $1 AND job_id = $6`,
          [matchId, q.category, q.question, sortOrder, q.reference_answer || null, jobId]
        );
        keptIds.add(matchId);
      } else {
        const ins = await client.query(
          `INSERT INTO job_interview_questions (job_id, category, question, sort_order, reference_answer)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [jobId, q.category, q.question, sortOrder, q.reference_answer || null]
        );
        keptIds.add(Number((ins.rows[0] as { id: number | string }).id));
      }
    }

    // Only delete removed questions that have ZERO linked feedback rows.
    const deletableIds = existingRows
      .filter((r) => !keptIds.has(Number(r.id)) && !r.has_feedback)
      .map((r) => Number(r.id));
    if (deletableIds.length > 0) {
      await client.query(
        `DELETE FROM job_interview_questions WHERE job_id = $1 AND id = ANY($2::bigint[])`,
        [jobId, deletableIds]
      );
    }

    await client.query("COMMIT");
    return {
      preserved_with_feedback: existingRows.filter((r) => !keptIds.has(Number(r.id)) && r.has_feedback).length,
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("jobs.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const jobId = parsePositiveInt(params.id);
    if (!jobId) return NextResponse.json({ error: "Invalid job id" }, { status: 400 });

    const jobExists = await query(`SELECT j.id FROM jobs j WHERE j.id = $1 LIMIT 1`, [jobId]);
    if (jobExists.rowCount === 0) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    const rows = await query(
      `SELECT q.id, q.category, q.question, q.reference_answer, q.sort_order, q.created_at
       FROM job_interview_questions q
       WHERE q.job_id = $1
       ORDER BY q.category, q.sort_order, q.id`,
      [jobId]
    );
    return NextResponse.json({ questions: rows.rows });
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") return NextResponse.json({ questions: [] });
    console.error("GET interview-questions", error);
    return NextResponse.json({ error: "Failed to fetch interview questions" }, { status: 500 });
  }
}

export async function PUT(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const jobId = parsePositiveInt(params.id);
    if (!jobId) return NextResponse.json({ error: "Invalid job id" }, { status: 400 });

    const jobAccess = await query(
      `SELECT j.id FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1`,
      [jobId, auth.access.user_id]
    );
    if (jobAccess.rowCount === 0) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const questions = Array.isArray((body as { questions?: unknown }).questions)
      ? ((body as { questions: unknown[] }).questions).slice(0, 80)
      : [];

    const normalized: QuestionPayload[] = [];
    for (let idx = 0; idx < questions.length; idx += 1) {
      const q = questions[idx] as Record<string, unknown> | null;
      if (!q || typeof q !== "object") continue;
      const category = String(q.category || "") as QuestionCategory;
      const question = typeof q.question === "string" ? q.question.trim().slice(0, 500) : "";
      if (!QUESTION_CATEGORIES.includes(category) || !question) continue;
      const rawSort = Number(q.sort_order);
      normalized.push({
        id: parsePositiveInt(q.id),
        category,
        question,
        reference_answer: typeof q.reference_answer === "string" ? q.reference_answer.trim().slice(0, 1000) : "",
        sort_order: Number.isInteger(rawSort) && rawSort > 0 ? Math.min(100, rawSort) : idx + 1,
      });
    }

    const meta = await saveQuestionsPreservingFeedback(jobId, normalized);
    return NextResponse.json({ ok: true, count: normalized.length, ...meta });
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") {
      return NextResponse.json({ error: "Run latest migrations to enable interview questions" }, { status: 400 });
    }
    console.error("PUT interview-questions", error);
    return NextResponse.json({ error: "Failed to save interview questions" }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const jobId = parsePositiveInt(params.id);
    if (!jobId) return NextResponse.json({ error: "Invalid job id" }, { status: 400 });

    const jobRes = await query(
      `SELECT id, title, description, employment_type
       FROM jobs
       WHERE id = $1
         AND ${jobEditPredicate("jobs", "$2")}
       LIMIT 1`,
      [jobId, auth.access.user_id]
    );
    if (jobRes.rowCount === 0) return NextResponse.json({ error: "Job not found" }, { status: 404 });
    const job = jobRes.rows[0] as { title: string; description: string; employment_type: string };

    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    const skills = typeof body?.skills === "string" ? body.skills.trim() : "";

    const { generated_mode, questions } = await buildInterviewQuestionSet({
      title: job.title,
      description: job.description || "",
      employmentType: job.employment_type || "",
      skills,
    });

    await saveQuestionsPreservingFeedback(jobId, questions);
    return NextResponse.json({ generated_mode, questions });
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") {
      return NextResponse.json({ error: "Run latest migrations to enable interview questions" }, { status: 400 });
    }
    console.error("POST interview-questions", error);
    return NextResponse.json({ error: "Failed to generate interview questions" }, { status: 500 });
  }
}
