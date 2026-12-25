import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { parsePositiveInt } from "@/lib/security";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const ip = getClientIp(request);
  const rl = checkSlidingRateLimit(`screening:public:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please try again shortly." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  try {
    const testId = parsePositiveInt(params.id);
    if (!testId) {
      return NextResponse.json({ error: "Invalid test id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const url = new URL(request.url);
    const token = String(url.searchParams.get("token") || "").trim();
    const deviceId = String(url.searchParams.get("device_id") || "").trim().slice(0, 128);
    if (!token || token.length > 200) {
      return NextResponse.json({ error: "Token is required" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const testRes = await query(
      `
      SELECT
        st.id,
        st.status,
        st.expires_at,
        st.submitted_at,
        st.score,
        st.feedback,
        st.strengths,
        st.weaknesses,
        st.quality_flag,
        c.full_name AS candidate_name,
        j.title AS job_title
      FROM screening_tests st
      JOIN candidates c ON c.id = st.candidate_id
      JOIN jobs j ON j.id = st.job_id
      WHERE st.id = $1
        AND st.access_token = $2
      LIMIT 1
      `,
      [testId, token],
    );
    if (testRes.rowCount === 0) {
      return NextResponse.json({ error: "Test not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const test = testRes.rows[0] as Record<string, unknown>;
    const expired = new Date(String(test.expires_at)).getTime() <= Date.now();
    if (expired && test.status === "pending") {
      await query(
        `UPDATE screening_tests SET status = 'expired', updated_at = NOW() WHERE id = $1 AND status = 'pending'`,
        [testId],
      );
      test.status = "expired";
    }

    const questionsRes = await query(
      `
      SELECT id, question_type, question_text, sort_order
      FROM screening_test_questions
      WHERE test_id = $1
      ORDER BY sort_order ASC, id ASC
      `,
      [testId],
    );

    const answersRes = await query(
      `
      SELECT question_id, answer_text
      FROM screening_test_answers
      WHERE test_id = $1
      `,
      [testId],
    );
    const answerMap = new Map<number, string>(
      answersRes.rows.map((r: Record<string, unknown>) => [Number(r.question_id), String(r.answer_text || "")]),
    );

    let draftMap = new Map<number, string>();
    if (deviceId && test.status === "pending") {
      try {
        const draftRes = await query(
          `SELECT answers_json FROM screening_test_drafts WHERE test_id = $1 AND device_id = $2 LIMIT 1`,
          [testId, deviceId],
        );
        const raw = draftRes.rows?.[0]?.answers_json as Record<string, unknown> | undefined;
        if (raw && typeof raw === "object") {
          for (const [k, v] of Object.entries(raw)) {
            const id = parsePositiveInt(k);
            if (id) draftMap.set(id, String(v ?? ""));
          }
        }
      } catch {
        draftMap = new Map();
      }
    }

    const questions = questionsRes.rows.map((q: Record<string, unknown>) => {
      const qid = Number(q.id);
      const saved = answerMap.get(qid) || "";
      const draft = draftMap.get(qid) || "";
      return {
        id: qid,
        question_type: String(q.question_type),
        question_text: String(q.question_text),
        sort_order: Number(q.sort_order || 0),
        answer_text: saved || draft,
      };
    });

    return NextResponse.json(
      {
        test: {
          id: Number(test.id),
          status: String(test.status),
          expires_at: String(test.expires_at),
          submitted_at: test.submitted_at ? String(test.submitted_at) : null,
          score: test.score == null ? null : Number(test.score),
          feedback: test.feedback || null,
          strengths: test.strengths || null,
          weaknesses: test.weaknesses || null,
          quality_flag: test.quality_flag || null,
          candidate_name: String(test.candidate_name || "Candidate"),
          job_title: String(test.job_title || "Role"),
        },
        questions,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("Error loading screening test", error);
    return NextResponse.json({ error: "Failed to load screening test" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
