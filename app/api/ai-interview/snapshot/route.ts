import { NextResponse } from "next/server";
import { requireCandidateInterview } from "@/lib/aiInterviews/access";
import { aiInterviewConfig } from "@/lib/aiInterviews/config";
import { storeInterviewSnapshot } from "@/lib/aiInterviews/storage";
import {
  checkAiInterviewRateLimit,
  readBoundedBody,
  safeUploadErrorMessage,
} from "@/lib/aiInterviews/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const interview = await requireCandidateInterview();
  if (!interview) return NextResponse.json({ error: "Interview session is invalid" }, { status: 401 });
  const limited = checkAiInterviewRateLimit(request, "snapshot", interview.id, 10, 60_000);
  if (limited) return limited;
  if (interview.status !== "IN_PROGRESS") return NextResponse.json({ error: "Interview is not in progress" }, { status: 409 });
  if (!interview.camera_required) return NextResponse.json({ error: "Camera capture is not enabled" }, { status: 409 });
  if (interview.snapshot_status === "CAPTURED") return NextResponse.json({ captured: true, existing: true });
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim() || "";
  if (contentType !== "image/jpeg") return NextResponse.json({ error: "Snapshot must be a JPEG image" }, { status: 415 });
  try {
    const bytes = await readBoundedBody(request, aiInterviewConfig.maxSnapshotBytes);
    const snapshot = await storeInterviewSnapshot({ interviewId: Number(interview.id), bytes, mimeType: contentType });
    return NextResponse.json({ captured: true, size: snapshot.size });
  } catch (error) {
    console.error("[ai-interviews] snapshot upload", error);
    const safe = safeUploadErrorMessage(error, "Snapshot could not be stored");
    return NextResponse.json({ error: safe.message }, { status: safe.status });
  }
}
