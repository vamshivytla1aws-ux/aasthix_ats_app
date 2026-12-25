import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { CALIBRATION_V3_ENABLED } from "@/lib/featureFlags";
import { createInterviewScorecard, getCalibrationSummary } from "@/lib/phase3/scorecards";
import { recordPhase3AuditEvent } from "@/lib/phase3/audit";
import { applicationAccessPredicate, applicationEditPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const VALID_RECOMMENDATIONS = new Set(["strong_hire", "hire", "hold", "reject"]);
const MAX_SCORECARD_BYTES = 16_384;

export async function GET() {
  const auth = await requirePermission("interviews.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!CALIBRATION_V3_ENABLED) {
    return NextResponse.json({ enabled: false, operation_status: "blocked", calibration: [] }, { headers: NO_STORE_HEADERS });
  }
  try {
    const hasTeam = await hasJobTeamTable();
    // Scope calibration summary with applicationAccessPredicate.
    void applicationAccessPredicate;
    const calibration = await getCalibrationSummary(auth.access.user_id, hasTeam);
    return NextResponse.json(
      { enabled: true, operation_status: "success", calibration, generated_at: new Date().toISOString() },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("GET /api/interviews/scorecard", error);
    return NextResponse.json({ error: "Failed to load calibration summary" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("interviews.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!CALIBRATION_V3_ENABLED) {
    return NextResponse.json({ enabled: false, operation_status: "blocked", scorecard: null }, { headers: NO_STORE_HEADERS });
  }
  try {
    const body = await request.json().catch(() => null);
    const applicationId = parsePositiveInt(body?.application_id);
    if (!applicationId) {
      return NextResponse.json({ error: "application_id is required" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const rawRec = typeof body?.overall_recommendation === "string" ? body.overall_recommendation.trim().toLowerCase() : "";
    if (rawRec && !VALID_RECOMMENDATIONS.has(rawRec)) {
      return NextResponse.json(
        { error: "overall_recommendation must be strong_hire, hire, hold, or reject" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const scorecardObj = body?.scorecard && typeof body.scorecard === "object" && !Array.isArray(body.scorecard)
      ? (body.scorecard as Record<string, unknown>)
      : {};
    if (JSON.stringify(scorecardObj).length > MAX_SCORECARD_BYTES) {
      return NextResponse.json({ error: "Scorecard payload is too large." }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const hasTeam = await hasJobTeamTable();
    const appAccess = await query(
      `SELECT 1 FROM applications a WHERE a.id = $1 AND ${applicationEditPredicate("a", "$2", hasTeam)} LIMIT 1`,
      [applicationId, auth.access.user_id]
    );
    if (!appAccess.rowCount) {
      return NextResponse.json({ error: "Application not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const created = await createInterviewScorecard({
      applicationId,
      interviewerUserId: auth.access.user_id,
      roundLabel: typeof body?.round_label === "string" ? body.round_label.trim().slice(0, 120) : null,
      scorecard: scorecardObj,
      overallRecommendation: rawRec || null,
    });
    await recordPhase3AuditEvent({
      actorUserId: auth.access.user_id,
      action: "phase3.scorecard.created",
      metadata: { application_id: applicationId, scorecard_id: created.id },
    });
    const warnings = created.rubric_completeness < 70 ? ["Decision-quality warning: rubric coverage is below 70%."] : [];
    return NextResponse.json(
      {
        enabled: true,
        operation_status: warnings.length ? "partial" : "success",
        scorecard: created,
        rubric_completeness: created.rubric_completeness,
        evidence_gaps: created.evidence_gaps,
        calibration_bucket: created.calibration_bucket,
        warnings,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("POST /api/interviews/scorecard", error);
    return NextResponse.json({ error: "Failed to save scorecard" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
