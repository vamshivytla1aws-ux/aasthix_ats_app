import { NextResponse } from "next/server";
import { requireWorkspaceOwner } from "@/lib/rbac";
import { COMPLIANCE_V4_ENABLED } from "@/lib/featureFlags";
import { createExportRequest } from "@/lib/phase4/service";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_SCOPE_BYTES = 4_096;

export async function POST(request: Request) {
  const auth = await requireWorkspaceOwner();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!COMPLIANCE_V4_ENABLED) {
    return NextResponse.json(
      {
        enabled: false,
        request: null,
        operation_status: "blocked",
        health_status: "blocked",
        user_message: "Compliance governance is disabled by flag.",
        trace_id: `compliance-export-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  }
  try {
    const body = (await request.json().catch(() => ({}))) as { scope?: unknown };
    const scope = body?.scope && typeof body.scope === "object" && !Array.isArray(body.scope) ? (body.scope as Record<string, unknown>) : {};
    if (JSON.stringify(scope).length > MAX_SCOPE_BYTES) {
      return NextResponse.json({ error: "Export scope payload is too large." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const reqRecord = await createExportRequest({ requested_by: auth.access.user_id, scope });
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "compliance.export_requested",
      metadata: { request_id: (reqRecord as { id?: unknown })?.id ?? null },
    }).catch(() => {});
    return NextResponse.json(
      {
        enabled: true,
        request: reqRecord,
        operation_status: "success",
        health_status: "healthy",
        user_message: "Export request submitted.",
        last_evaluated_at: new Date().toISOString(),
        owner: "compliance-admin",
        trace_id: `compliance-export-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("POST /api/compliance/data-export/request", error);
    return NextResponse.json({ error: "Failed to create export request" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
