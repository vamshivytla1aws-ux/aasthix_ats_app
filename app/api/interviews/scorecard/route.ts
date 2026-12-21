import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { CALIBRATION_V3_ENABLED } from "@/lib/featureFlags";
import { createInterviewScorecard, getCalibrationSummary } from "@/lib/phase3/scorecards";
import { recordPhase3AuditEvent } from "@/lib/phase3/audit";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requirePermission("interviews.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!CALIBRATION_V3_ENABLED) return NextResponse.json({ enabled: false, operation_status: "blocked", calibration: [] });
  try {
    const calibration = await getCalibrationSummary();
    return NextResponse.json({ enabled: true, operation_status: "success", calibration, generated_at: new Date().toISOString() });
  } catch (error) {
    console.error("GET /api/interviews/scorecard", error);
    return NextResponse.json({ error: "Failed to load calibration summary" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("interviews.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!CALIBRATION_V3_ENABLED) return NextResponse.json({ enabled: false, operation_status: "blocked", scorecard: null });
  try {
    const body = await request.json().catch(() => null);
    const applicationId = parsePositiveInt(body?.application_id);
    if (!applicationId) {
      return NextResponse.json({ error: "application_id is required" }, { status: 400 });
    }
    const hasTeam = await hasJobTeamTable();
    const appAccess = await query(
      `SELECT 1 FROM applications a WHERE a.id = $1 AND ${applicationAccessPredicate("a", "$2", hasTeam)} LIMIT 1`,
      [applicationId, auth.access.user_id]
    );
    if (!appAccess.rowCount) {
      return NextResponse.json({ error: "Application not found" }, { status: 404 });
    }
    const created = await createInterviewScorecard({
      applicationId,
      interviewerUserId: auth.access.user_id,
      roundLabel: typeof body?.round_label === "string" ? body.round_label.trim() : null,
      scorecard: body?.scorecard && typeof body.scorecard === "object" ? body.scorecard : {},
      overallRecommendation:
        typeof body?.overall_recommendation === "string" ? body.overall_recommendation.trim() : null,
    });
    await recordPhase3AuditEvent({
      actorUserId: auth.access.user_id,
      action: "phase3.scorecard.created",
      metadata: { application_id: applicationId, scorecard_id: created.id },
    });
    const warnings = created.rubric_completeness < 70 ? ["Decision-quality warning: rubric coverage is below 70%."] : [];
    return NextResponse.json({
      enabled: true,
      operation_status: warnings.length ? "partial" : "success",
      scorecard: created,
      rubric_completeness: created.rubric_completeness,
      evidence_gaps: created.evidence_gaps,
      calibration_bucket: created.calibration_bucket,
      warnings,
    });
  } catch (error) {
    console.error("POST /api/interviews/scorecard", error);
    return NextResponse.json({ error: "Failed to save scorecard" }, { status: 500 });
  }
}
