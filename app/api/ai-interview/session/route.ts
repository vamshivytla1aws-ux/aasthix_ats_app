import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireAiInterviewEnabled } from "@/lib/aiInterviews/config";
import { AI_INTERVIEW_SESSION_COOKIE, createCandidateSession, hashInterviewToken } from "@/lib/aiInterviews/token";
import { checkAiInterviewRateLimit, noStoreJson } from "@/lib/aiInterviews/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const limited = checkAiInterviewRateLimit(request, "session", "exchange", 20, 60_000);
  if (limited) return limited;
  try {
    requireAiInterviewEnabled();
    const body = await request.json().catch(() => null);
    const token = String(body?.token || "").trim();
    if (token.length < 32 || token.length > 200) return noStoreJson({ error: "Invalid interview link" }, { status: 400 });
    const result = await query(
      `SELECT ai.id,ai.candidate_id,ai.status,ai.title,ai.instructions,ai.duration_minutes,ai.expires_at,
              ai.camera_required,ai.microphone_required,ai.recording_enabled,ai.screen_share_enabled,
              ai.fullscreen_required,ai.face_monitoring_enabled,ai.gaze_monitoring_enabled,
              c.full_name AS candidate_name,j.title AS job_title,ai.adaptive_config_json
         FROM ai_interviews ai JOIN candidates c ON c.id=ai.candidate_id JOIN jobs j ON j.id=ai.job_id
        WHERE ai.secure_token_hash=$1 AND ai.token_revoked_at IS NULL LIMIT 1`,
      [hashInterviewToken(token)]
    );
    if (!result.rowCount) return noStoreJson({ error: "This interview link is invalid or has been revoked." }, { status: 404 });
    const row = result.rows[0];
    const expiresAt = new Date(row.expires_at);
    const remainingSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
    if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) {
      await query(`UPDATE ai_interviews SET status='EXPIRED',updated_at=NOW() WHERE id=$1 AND status NOT IN ('COMPLETED','CANCELLED')`, [row.id]);
      return noStoreJson({ error: "This interview link has expired." }, { status: 410 });
    }
    if (["COMPLETED","CANCELLED","EXPIRED"].includes(row.status)) return noStoreJson({ error: `This interview is ${String(row.status).toLowerCase()}.` }, { status: 409 });
    if (row.status === "DRAFT") return noStoreJson({ error: "This interview has not been activated yet." }, { status: 409 });
    
    if (row.adaptive_config_json?.windowStart) {
      const windowStart = new Date(row.adaptive_config_json.windowStart).getTime();
      if (windowStart > Date.now()) {
        const opensAt = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(new Date(windowStart));
        return noStoreJson({ error: `This interview window has not opened yet. It will open on ${opensAt}.` }, { status: 403 });
      }
    }
    const tokenHash = hashInterviewToken(token);
    const session = await createCandidateSession({ interviewId: Number(row.id), candidateId: Number(row.candidate_id), tokenHash, expiresAt });
    const response = noStoreJson({
      interview: {
        id: row.id,title: row.title,instructions: row.instructions,duration_minutes: row.duration_minutes,expires_at: row.expires_at,
        candidate_name: row.candidate_name,job_title: row.job_title,status: row.status,
        requirements: { camera: row.camera_required,microphone: row.microphone_required,recording: row.recording_enabled,
          screen_share: row.screen_share_enabled,fullscreen: row.fullscreen_required,face_monitoring: row.face_monitoring_enabled,gaze_monitoring: row.gaze_monitoring_enabled },
      },
    });
    const maxAge = Math.min(24 * 60 * 60, remainingSeconds);
    response.cookies.set(AI_INTERVIEW_SESSION_COOKIE, session, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge });
    return response;
  } catch (error) {
    if (typeof error === "object" && error && "status" in error && Number((error as { status?: unknown }).status) === 404) {
      return NextResponse.json({ error: "AI Interviews are disabled." }, { status: 404 });
    }
    console.error("[ai-interview] session exchange", error);
    return noStoreJson({ error: "Unable to open interview" }, { status: 500 });
  }
}
