import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/rbac";
import { INTEGRATIONS_V4_ENABLED } from "@/lib/featureFlags";
import { updateConnector } from "@/lib/phase4/service";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!INTEGRATIONS_V4_ENABLED) {
    return NextResponse.json(
      {
        enabled: false,
        connector: null,
        operation_status: "blocked",
        health_status: "blocked",
        user_message: "Integrations are disabled by flag.",
        trace_id: `integrations-connector-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  }
  const id = parsePositiveInt(params.id);
  if (!id) return NextResponse.json({ error: "Invalid connector id" }, { status: 400, headers: NO_STORE_HEADERS });
  return NextResponse.json(
    {
      enabled: true,
      id,
      operation_status: "success",
      health_status: "healthy",
      trace_id: `integrations-connector-${Date.now()}`,
    },
    { headers: NO_STORE_HEADERS },
  );
}

export async function PUT(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!INTEGRATIONS_V4_ENABLED) {
    return NextResponse.json(
      {
        enabled: false,
        connector: null,
        operation_status: "blocked",
        health_status: "blocked",
        user_message: "Integrations are disabled by flag.",
        trace_id: `integrations-connector-update-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  }
  const id = parsePositiveInt(params.id);
  if (!id) return NextResponse.json({ error: "Invalid connector id" }, { status: 400, headers: NO_STORE_HEADERS });
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const config = body.config && typeof body.config === "object" && !Array.isArray(body.config)
      ? (body.config as Record<string, unknown>)
      : undefined;
    const health = body.health && typeof body.health === "object" && !Array.isArray(body.health)
      ? (body.health as Record<string, unknown>)
      : undefined;
    const connector = await updateConnector(id, {
      status: typeof body.status === "string" ? body.status : undefined,
      config,
      vault_ref: typeof body.vault_ref === "string" ? body.vault_ref : undefined,
      health,
    });
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "integrations.connector.updated",
      metadata: { connector_id: id, status: connector.status },
    }).catch(() => {});
    return NextResponse.json(
      {
        enabled: true,
        connector: { ...connector, config: undefined, vault_ref: connector.vault_ref ? "configured" : null },
        operation_status: "success",
        health_status: connector.status === "failed" ? "warning" : "healthy",
        user_message: "Connector updated.",
        last_evaluated_at: new Date().toISOString(),
        owner: "integration-admin",
        trace_id: `integrations-connector-update-${Date.now()}`,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("PUT /api/integrations/connectors/:id", error);
    return NextResponse.json({ error: "Failed to update connector" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
