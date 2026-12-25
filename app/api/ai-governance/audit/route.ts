import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { AI_GOVERNANCE_V4_ENABLED } from "@/lib/featureFlags";
import { getAiGovernanceAudit } from "@/lib/phase4/service";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const auth = await requirePermission("audit.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!AI_GOVERNANCE_V4_ENABLED) {
    return NextResponse.json(
      {
        enabled: false,
        records: [],
        operation_status: "blocked",
        health_status: "blocked",
        user_message: "AI governance is disabled by flag.",
        trace_id: `ai-gov-audit-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  }
  try {
    const url = new URL(request.url);
    const limit = Math.min(500, parsePositiveInt(url.searchParams.get("limit")) || 100);
    const records = await getAiGovernanceAudit(limit);
    return NextResponse.json(
      {
        enabled: true,
        records,
        operation_status: "success",
        health_status: "healthy",
        last_evaluated_at: new Date().toISOString(),
        owner: "ai-governance-admin",
        trace_id: `ai-gov-audit-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("GET /api/ai-governance/audit", error);
    return NextResponse.json({ error: "Failed to load AI governance audit" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
