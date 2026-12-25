import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { evaluateScreeningAnswers } from "@/lib/screeningAi";
import { logScreeningAudit } from "@/lib/screeningAudit";
import { nextStageFromScreeningScore, SCREENING_PASS_THRESHOLD } from "@/lib/screeningDecision";
import { parsePositiveInt } from "@/lib/security";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_ANSWER_CHARS = 8_000;

type QaRow = {
  question_id: number;
  question_type: string;
  question_text: string;
  answer_text: string;
};

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const ip = getClientIp(request);
  const rl = checkSlidingRateLimit(`screening:submit:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many submission attempts. Please try again shortly." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const testId = parsePositiveInt(params.id);
  if (!testId) {
    return NextResponse.json({ error: "Invalid test id" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let body: { token?: unknown; answers?: unknown };
  try {
    body = (await request.json()) as { token?: unknown; answers?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const token = String(body?.token || "").trim();
  const answers = Array.isArray(body?.answers) ? body.answers : [];
  if (!token || token.length > 200) {
    return NextResponse.json({ error: "Token is required" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let qa: QaRow[] = [];
  let applicationId = 0;
  let candidateId = 0;
  let jobTitle = "";
  let jobDescription = "";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const testRes = await client.query(
      `
      SELECT st.id, st.application_id, st.candidate_id, st.job_id, st.status, st.expires_at, st.submitted_at,
             j.title AS job_title, j.description AS job_description
      FROM screening_tests st
      JOIN jobs j ON j.id = st.job_id
      WHERE st.id = $1
        AND st.access_token = $2
      FOR UPDATE
      LIMIT 1
      `,
      [testId, token],
    );
    if (testRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Test not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const test = testRes.rows[0] as Record<string, unknown>;
    applicationId = Number(test.application_id);
    candidateId = Number(test.candidate_id);
    jobTitle = String(test.job_title || "");
    jobDescription = String(test.job_description || "");

    const isExpired = new Date(String(test.expires_at)).getTime() <= Date.now();
    if (isExpired) {
      await client.query(
        `UPDATE screening_tests SET status = 'expired', updated_at = NOW() WHERE id = $1 AND status = 'pending'`,
        [testId],
      );
      await client.query("COMMIT");
      return NextResponse.json({ error: "Test link expired. Contact recruiter for resend." }, { status: 410, headers: NO_STORE_HEADERS });
    }
    if (test.status !== "pending" || test.submitted_at) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Test already submitted." }, { status: 409, headers: NO_STORE_HEADERS });
    }

    const questionsRes = await client.query(
      `
      SELECT id, question_type, question_text
      FROM screening_test_questions
      WHERE test_id = $1
      ORDER BY sort_order ASC, id ASC
      `,
      [testId],
    );
    if (questionsRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "No questions found for this test." }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const answerMap = new Map<number, string>();
    for (const row of answers) {
      const questionId = parsePositiveInt((row as Record<string, unknown>)?.question_id);
      if (!questionId) continue;
      answerMap.set(questionId, String((row as Record<string, unknown>)?.answer_text || "").trim().slice(0, MAX_ANSWER_CHARS));
    }

    qa = questionsRes.rows.map((q: Record<string, unknown>) => {
      const id = Number(q.id);
      return {
        question_id: id,
        question_type: String(q.question_type || "technical"),
        question_text: String(q.question_text || ""),
        answer_text: answerMap.get(id) || "",
      };
    });

    if (qa.some((x) => x.answer_text.length === 0)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Please answer all questions before submitting." }, { status: 400, headers: NO_STORE_HEADERS });
    }

    await client.query(`DELETE FROM screening_test_answers WHERE test_id = $1`, [testId]);
    for (const item of qa) {
      await client.query(
        `
        INSERT INTO screening_test_answers (test_id, question_id, answer_text, created_at)
        VALUES ($1, $2, $3, NOW())
        `,
        [testId, item.question_id, item.answer_text],
      );
    }

    // Transition to 'evaluating' atomically so concurrent submits cannot overwrite answers.
    await client.query(
      `UPDATE screening_tests SET status = 'submitted', submitted_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'pending'`,
      [testId],
    );

    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Error submitting screening test (tx1)", e);
    return NextResponse.json({ error: "Failed to submit screening test" }, { status: 500, headers: NO_STORE_HEADERS });
  } finally {
    client.release();
  }

  // Evaluate outside DB transaction so OpenAI latency never holds row locks.
  const finalEval = await evaluateScreeningAnswers({
    jobTitle,
    jobDescription,
    skillsCsv: "",
    questions: qa.map((x) => ({
      question_type: x.question_type,
      question_text: x.question_text,
      answer_text: x.answer_text,
    })),
  });

  // Never auto-fail candidates on OpenAI outage/fallback — keep in Screening for manual review.
  const nextStage: "Screening" | "Interview" | "Screening Failed" =
    finalEval.isFallback || finalEval.score === null
      ? "Screening"
      : nextStageFromScreeningScore(finalEval.score);

  const client2 = await pool.connect();
  try {
    await client2.query("BEGIN");
    const upd = await client2.query(
      `
      UPDATE screening_tests
      SET score = $2,
          feedback = $3,
          strengths = $4,
          weaknesses = $5,
          quality_flag = $6,
          ai_raw = $7::jsonb,
          evaluation_model = $8,
          updated_at = NOW()
      WHERE id = $1 AND access_token = $9
      RETURNING id, application_id, candidate_id
      `,
      [
        testId,
        finalEval.score,
        finalEval.feedback,
        finalEval.strengths,
        finalEval.weaknesses,
        finalEval.quality_flag,
        JSON.stringify(finalEval.ai_raw || {}),
        finalEval.model,
        token,
      ],
    );
    if (upd.rowCount === 0) {
      await client2.query("ROLLBACK");
      return NextResponse.json({ error: "Test not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const row = upd.rows[0] as Record<string, unknown>;
    applicationId = Number(row.application_id);
    candidateId = Number(row.candidate_id);

    // Only transition application if it is still in Screening (never overwrite recruiter decisions).
    if (nextStage !== "Screening") {
      await client2.query(
        `UPDATE applications SET stage = $2, status = $2, updated_at = NOW() WHERE id = $1 AND stage = 'Screening'`,
        [applicationId, nextStage],
      );
    }

    await client2.query(`DELETE FROM screening_test_drafts WHERE test_id = $1`, [testId]).catch(() => {});
    await client2.query("COMMIT");
  } catch (e) {
    await client2.query("ROLLBACK").catch(() => {});
    console.error("Error finalizing screening submit", e);
    return NextResponse.json({ error: "Failed to finalize submission" }, { status: 500, headers: NO_STORE_HEADERS });
  } finally {
    client2.release();
  }

  try {
    const msg =
      finalEval.isFallback || finalEval.score === null
        ? "Screening submitted — pending manual recruiter review"
        : finalEval.score >= SCREENING_PASS_THRESHOLD
          ? `Screening completed (score ${finalEval.score}/100)`
          : `Screening below threshold (score ${finalEval.score}/100)`;
    await pool.query(
      `INSERT INTO candidate_activity (candidate_id, type, description, created_at) VALUES ($1, 'Screening', $2, NOW())`,
      [candidateId, msg],
    );
  } catch {
    // optional table guard
  }

  await logScreeningAudit({
    event_type: "submitted",
    application_id: applicationId,
    test_id: testId,
    candidate_id: candidateId,
    created_by_user_id: null,
    metadata: {
      score: finalEval.score,
      next_stage: nextStage,
      quality_flag: finalEval.quality_flag,
      evaluation_model: finalEval.model,
      manual_review_required: finalEval.isFallback,
    },
  });

  return NextResponse.json(
    {
      ok: true,
      stage: nextStage,
      manual_review_required: finalEval.isFallback,
      evaluation: {
        score: finalEval.score,
        feedback: finalEval.feedback,
        strengths: finalEval.strengths,
        weaknesses: finalEval.weaknesses,
        quality_flag: finalEval.quality_flag,
      },
    },
    { headers: NO_STORE_HEADERS },
  );
}
