import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { CALIBRATION_V3_ENABLED } from "@/lib/featureFlags";
import { getScorecardTemplate, upsertScorecardTemplate } from "@/lib/phase3/scorecards";
import { recordPhase3AuditEvent } from "@/lib/phase3/audit";
import { jobAccessPredicate, jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_TEMPLATE_BYTES = 16_384;

export async function GET(request: Request) {
  const auth = await requirePermission("interviews.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!CALIBRATION_V3_ENABLED) {
    return NextResponse.json({ enabled: false, operation_status: "blocked", template: null }, { headers: NO_STORE_HEADERS });
  }
  const url = new URL(request.url);
  const jobId = parsePositiveInt(url.searchParams.get("job_id"));
  if (!jobId) {
    return NextResponse.json({ error: "job_id query param is required" }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    const jobCheck = await query(
      `SELECT 1 FROM jobs j WHERE j.id = $1 AND ${jobAccessPredicate("j", "$2")} LIMIT 1`,
      [jobId, auth.access.user_id]
    );
    if (!jobCheck.rowCount) {
      return NextResponse.json({ error: "Job not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const template = await getScorecardTemplate(jobId);
    return NextResponse.json({ enabled: true, operation_status: "success", template }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/interviews/scorecard-template", error);
    return NextResponse.json({ error: "Failed to load scorecard template" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PUT(request: Request) {
  const auth = await requirePermission("interviews.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!CALIBRATION_V3_ENABLED) {
    return NextResponse.json({ enabled: false, operation_status: "blocked", template: null }, { headers: NO_STORE_HEADERS });
  }
  try {
    const body = await request.json().catch(() => null);
    const jobId = parsePositiveInt(body?.job_id);
    if (!jobId) {
      return NextResponse.json({ error: "job_id is required" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const jobCheck = await query(
      `SELECT 1 FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1`,
      [jobId, auth.access.user_id]
    );
    if (!jobCheck.rowCount) {
      return NextResponse.json({ error: "Job not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const template = body?.template && typeof body.template === "object" && !Array.isArray(body.template)
      ? (body.template as Record<string, unknown>)
      : {};
    if (JSON.stringify(template).length > MAX_TEMPLATE_BYTES) {
      return NextResponse.json({ error: "Scorecard template is too large." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const saved = await upsertScorecardTemplate(jobId, template, auth.access.user_id);
    await recordPhase3AuditEvent({
      actorUserId: auth.access.user_id,
      action: "phase3.scorecard.template_updated",
      metadata: { job_id: jobId },
    });
    return NextResponse.json({ enabled: true, operation_status: "success", template: saved }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("PUT /api/interviews/scorecard-template", error);
    return NextResponse.json({ error: "Failed to update scorecard template" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
