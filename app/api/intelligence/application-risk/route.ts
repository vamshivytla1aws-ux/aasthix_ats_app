import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { INTELLIGENCE_V3_ENABLED } from "@/lib/featureFlags";
import { getApplicationRisks } from "@/lib/phase3/intelligence";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const auth = await requirePermission("pipeline.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!INTELLIGENCE_V3_ENABLED) {
    return NextResponse.json({ enabled: false, rows: [], operation_status: "blocked" }, { headers: NO_STORE_HEADERS });
  }
  try {
    const url = new URL(request.url);
    const applicationIdRaw = url.searchParams.get("application_id");
    let applicationId: number | undefined;
    if (applicationIdRaw !== null && applicationIdRaw.trim() !== "") {
      const parsed = parsePositiveInt(applicationIdRaw);
      if (!parsed) {
        return NextResponse.json({ error: "Invalid application_id" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      applicationId = parsed;
    }
    const rows = await getApplicationRisks(applicationId, auth.access.user_id);
    return NextResponse.json(
      {
        enabled: true,
        rows,
        definition_used: "Application risk model (heuristic-v1) based on stage/interview freshness and no-show signals",
        timezone_used: "Asia/Kolkata",
        verified: true,
        sample_ids: rows.slice(0, 10).map((item) => item.entity_id),
        generated_at: new Date().toISOString(),
        operation_status: "success",
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("GET /api/intelligence/application-risk", error);
    return NextResponse.json({ error: "Failed to load application risk insights" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
