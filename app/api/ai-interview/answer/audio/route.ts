import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireCandidateInterview } from "@/lib/aiInterviews/access";
import { aiInterviewConfig } from "@/lib/aiInterviews/config";
import { storeAnswerAudio } from "@/lib/aiInterviews/storage";
import {
  checkAiInterviewRateLimit,
  readBoundedBody,
  safeUploadErrorMessage,
} from "@/lib/aiInterviews/security";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const interview = await requireCandidateInterview();
  if (!interview) return NextResponse.json({ error: "Interview session is invalid" }, { status: 401 });
  const limited = checkAiInterviewRateLimit(request, "answer-audio", interview.id, 30, 60_000);
  if (limited) return limited;
  if (interview.status !== "IN_PROGRESS") return NextResponse.json({ error: "Interview is not in progress" }, { status: 409 });
  const questionId = parsePositiveInt(request.headers.get("x-question-id"));
  if (!questionId) return NextResponse.json({ error: "Invalid question" }, { status: 400 });
  const valid = await query(`SELECT 1 FROM ai_interview_questions WHERE id=$1 AND interview_id=$2`, [questionId, interview.id]);
  if (!valid.rowCount) return NextResponse.json({ error: "Invalid question" }, { status: 400 });
  const mimeType = request.headers.get("content-type")?.split(";")[0]?.trim() || "audio/webm";
  try {
    const bytes = await readBoundedBody(request, aiInterviewConfig.maxAnswerAudioBytes);
    const audio = await storeAnswerAudio({ interviewId: Number(interview.id), questionId, bytes, mimeType });
    return NextResponse.json({ uploaded: true, size: audio.size });
  } catch (error) {
    console.error("[ai-interviews] answer audio upload", error);
    const safe = safeUploadErrorMessage(error, "Answer audio could not be stored");
    return NextResponse.json({ error: safe.message }, { status: safe.status });
  }
}
