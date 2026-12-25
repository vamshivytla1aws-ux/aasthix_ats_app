import { NextResponse } from "next/server";
import { requireCandidateInterview } from "@/lib/aiInterviews/access";
import { finalizeRecording } from "@/lib/aiInterviews/storage";
import {
  checkAiInterviewRateLimit,
  normalizeRecordingMimeType,
  safeUploadErrorMessage,
} from "@/lib/aiInterviews/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const interview = await requireCandidateInterview();
  if (!interview) return NextResponse.json({ error: "Interview session is invalid" }, { status: 401 });
  const limited = checkAiInterviewRateLimit(request, "recording-finalize", interview.id, 10, 60_000);
  if (limited) return limited;
  if (!interview.recording_enabled) return NextResponse.json({ error: "Recording is disabled" }, { status: 409 });
  if (!["IN_PROGRESS", "PROCESSING"].includes(String(interview.status))) {
    return NextResponse.json({ error: "Interview is not active" }, { status: 409 });
  }
  const body = await request.json().catch(() => null);
  const safeMimeType = normalizeRecordingMimeType(body?.mime_type || "video/webm");
  if (!safeMimeType) {
    return NextResponse.json({ error: "Unsupported recording MIME type" }, { status: 400 });
  }
  const rawDuration = Number(body?.duration_seconds || 0);
  const durationSeconds = Number.isFinite(rawDuration) ? Math.max(0, Math.min(86400, Math.round(rawDuration))) : 0;
  try {
    const recording = await finalizeRecording({ interviewId:Number(interview.id),uploadId:String(body?.upload_id||""),mimeType:safeMimeType,durationSeconds });
    return NextResponse.json({ finalized:true,size:recording.size });
  } catch (error) {
    console.error("[ai-interviews] recording finalize", error);
    const safe = safeUploadErrorMessage(error, "Recording finalization failed");
    return NextResponse.json({ error: safe.message }, { status: safe.status });
  }
}
