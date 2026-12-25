import { NextResponse } from "next/server";
import { requireCandidateInterview } from "@/lib/aiInterviews/access";
import { aiInterviewConfig } from "@/lib/aiInterviews/config";
import { storeDesktopSnapshot } from "@/lib/aiInterviews/storage";
import {
  checkAiInterviewRateLimit,
  readBoundedBody,
  safeUploadErrorMessage,
} from "@/lib/aiInterviews/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const interview = await requireCandidateInterview();
  if (!interview) return NextResponse.json({ error: "Interview session is invalid" }, { status: 401 });
  const limited = checkAiInterviewRateLimit(request, "desktop-snapshot", interview.id, 12, 60_000);
  if (limited) return limited;
  if (interview.status !== "IN_PROGRESS") return NextResponse.json({ error: "Interview is not in progress" }, { status: 409 });
  if (!interview.screen_share_enabled) return NextResponse.json({ error: "Screen capture is not enabled" }, { status: 409 });
  
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim() || "";
  if (contentType !== "image/jpeg") return NextResponse.json({ error: "Snapshot must be a JPEG image" }, { status: 415 });
  
  try {
    const bytes = await readBoundedBody(request, aiInterviewConfig.maxSnapshotBytes);
    const snapshot = await storeDesktopSnapshot({ interviewId: Number(interview.id), bytes, mimeType: contentType });
    return NextResponse.json({ captured: true, size: snapshot.size });
  } catch (error) {
    console.error("[ai-interviews] desktop snapshot upload", error);
    const safe = safeUploadErrorMessage(error, "Desktop snapshot could not be stored");
    return NextResponse.json({ error: safe.message }, { status: safe.status });
  }
}
