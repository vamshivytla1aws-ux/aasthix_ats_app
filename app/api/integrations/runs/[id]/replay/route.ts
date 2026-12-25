import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/rbac";
import { INTEGRATIONS_V4_ENABLED } from "@/lib/featureFlags";
import { replayIntegrationRun } from "@/lib/phase4/service";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!INTEGRATIONS_V4_ENABLED) {
    return NextResponse.json(
      {
        enabled: false,
        run: null,
        operation_status: "blocked",
        health_status: "blocked",
        user_message: "Integrations are disabled by flag.",
        trace_id: `integrations-replay-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  }
  const runId = parsePositiveInt(params.id);
  if (!runId) return NextResponse.json({ error: "Invalid run id" }, { status: 400, headers: NO_STORE_HEADERS });
  try {
    const run = await replayIntegrationRun(runId);
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "integrations.run.replayed",
      metadata: { run_id: runId },
    }).catch(() => {});
    return NextResponse.json(
      {
        enabled: true,
        run,
        operation_status: "success",
        health_status: "healthy",
        user_message: "Integration run replayed.",
        last_evaluated_at: new Date().toISOString(),
        owner: "integration-admin",
        trace_id: `integrations-replay-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("POST /api/integrations/runs/:id/replay", error);
    return NextResponse.json({ error: "Failed to replay integration run" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
