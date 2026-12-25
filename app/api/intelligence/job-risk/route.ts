import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { INTELLIGENCE_V3_ENABLED } from "@/lib/featureFlags";
import { getJobRisks } from "@/lib/phase3/intelligence";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const auth = await requirePermission("jobs.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!INTELLIGENCE_V3_ENABLED) {
    return NextResponse.json({ enabled: false, rows: [], operation_status: "blocked" }, { headers: NO_STORE_HEADERS });
  }
  try {
    const url = new URL(request.url);
    const jobIdRaw = url.searchParams.get("job_id");
    let jobId: number | undefined;
    if (jobIdRaw !== null && jobIdRaw.trim() !== "") {
      const parsed = parsePositiveInt(jobIdRaw);
      if (!parsed) {
        return NextResponse.json({ error: "Invalid job_id" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      jobId = parsed;
    }
    const rows = await getJobRisks(jobId, auth.access.user_id);
    return NextResponse.json(
      {
        enabled: true,
        rows,
        definition_used: "Job fill-delay model (heuristic-v1) based on volume/interview/selection/staleness signals",
        timezone_used: "Asia/Kolkata",
        verified: true,
        sample_ids: rows.slice(0, 10).map((item) => item.entity_id),
        generated_at: new Date().toISOString(),
        operation_status: "success",
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("GET /api/intelligence/job-risk", error);
    return NextResponse.json({ error: "Failed to load job risk insights" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
