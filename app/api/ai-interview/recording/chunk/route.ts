import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireCandidateInterview } from "@/lib/aiInterviews/access";
import { aiInterviewConfig } from "@/lib/aiInterviews/config";
import { storeRecordingChunk } from "@/lib/aiInterviews/storage";
import {
  checkAiInterviewRateLimit,
  readBoundedBody,
  safeUploadErrorMessage,
} from "@/lib/aiInterviews/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const interview = await requireCandidateInterview();
  if (!interview) return NextResponse.json({ error: "Interview session is invalid" }, { status: 401 });
  const limited = checkAiInterviewRateLimit(request, "recording-chunk", interview.id, 180, 60_000);
  if (limited) return limited;
  if (!["IN_PROGRESS", "PROCESSING"].includes(String(interview.status))) {
    return NextResponse.json({ error: "Interview is not active" }, { status: 409 });
  }
  if (!interview.recording_enabled) return NextResponse.json({ error: "Recording is disabled" }, { status: 409 });
  const uploadId = String(request.headers.get("x-upload-id")||"");
  const sequence = Number(request.headers.get("x-chunk-sequence"));
  if (!Number.isInteger(sequence) || sequence<0) return NextResponse.json({ error: "Invalid chunk sequence" }, { status: 400 });
  try {
    const bytes = await readBoundedBody(request, aiInterviewConfig.maxChunkBytes);
    const stored = await storeRecordingChunk({ interviewId:Number(interview.id),uploadId,sequence,bytes });
    await query(`UPDATE ai_interviews SET video_status='UPLOADING',updated_at=NOW() WHERE id=$1`, [interview.id]);
    return NextResponse.json(stored);
  } catch (error) {
    console.error("[ai-interviews] recording chunk upload", error);
    const safe = safeUploadErrorMessage(error, "Chunk upload failed");
    return NextResponse.json({ error: safe.message }, { status: safe.status });
  }
}
