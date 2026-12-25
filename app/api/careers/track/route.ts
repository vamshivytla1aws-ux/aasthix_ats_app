import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCareersPublisherUserId } from "@/lib/careersPublisher";
import { getPublicCareersJob } from "@/lib/careersPublicJob";
import { parsePositiveInt } from "@/lib/security";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_CAREERS_TRACK_EVENTS = new Set([
  "view_job_list",
  "view_jd",
  "start_apply",
  "submit_success",
  "resume_file_selected",
  "apply_submit_click",
  "share_modal_open",
  "linkedin_ai_draft_requested",
  "linkedin_ai_draft_generated",
  "linkedin_ai_draft_failed",
  "linkedin_ai_preview_edited",
  "linkedin_ai_copy_and_share",
  "copy_public_link",
  "share_linkedin_click",
  "share_x_click",
  "copy_instagram_caption",
  "copy_short_caption",
  "copy_ready_post_text",
  "open_public_page",
]);

/**
 * Public funnel tracking (session id from client localStorage).
 */
export async function POST(request: Request) {
  try {
    const publisherId = getCareersPublisherUserId();
    if (publisherId == null) {
      return NextResponse.json({ ok: true, skipped: true });
    }

    const limit = checkSlidingRateLimit(`careers:track:${getClientIp(request)}`, 60, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many requests" },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      event_type?: string;
      job_id?: number | string | null;
      session_id?: string | null;
      meta?: Record<string, unknown>;
    };

    const eventType = String(body?.event_type || "").trim();
    if (!ALLOWED_CAREERS_TRACK_EVENTS.has(eventType)) {
      return NextResponse.json({ error: "Invalid event_type" }, { status: 400 });
    }

    const jobIdRaw = body?.job_id;
    const hasJobId = jobIdRaw != null && jobIdRaw !== "";
    const jobId = hasJobId ? parsePositiveInt(jobIdRaw) : null;
    if (hasJobId && !jobId) {
      return NextResponse.json({ error: "Invalid job_id" }, { status: 400 });
    }

    let trackingUserId = publisherId;
    if (jobId != null) {
      const publicJob = await getPublicCareersJob(jobId);
      if (!publicJob.job) {
        return NextResponse.json({ error: "Job not found" }, { status: 404 });
      }
      trackingUserId = Number(publicJob.job.created_by_user_id || publisherId);
    }

    const sessionId = String(body?.session_id || "").trim().slice(0, 128) || null;
    let metaJson = "{}";
    if (body?.meta && typeof body.meta === "object" && !Array.isArray(body.meta)) {
      const rawMeta = JSON.stringify(body.meta);
      metaJson = Buffer.byteLength(rawMeta, "utf8") <= 2048 ? rawMeta : '{"truncated":true}';
    }

    await query(
      `
      INSERT INTO careers_funnel_events (publisher_user_id, job_id, event_type, session_id, meta)
      VALUES ($1, $2, $3, $4, $5::jsonb)
      `,
      [trackingUserId, jobId, eventType, sessionId, metaJson]
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("careers/track POST", error);
    return NextResponse.json({ error: "Failed to record event" }, { status: 500 });
  }
}
