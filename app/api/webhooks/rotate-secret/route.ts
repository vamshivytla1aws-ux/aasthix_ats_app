import { NextResponse } from "next/server";
import { requireWorkspaceOwner } from "@/lib/rbac";
import { INTEGRATIONS_V4_ENABLED } from "@/lib/featureFlags";
import { rotateWebhookSecret } from "@/lib/phase4/service";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  const auth = await requireWorkspaceOwner();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  if (!INTEGRATIONS_V4_ENABLED) {
    return NextResponse.json({ enabled: false, secret: null }, { headers: NO_STORE_HEADERS });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as { secret_label?: unknown };
    const rawLabel = typeof body?.secret_label === "string" ? body.secret_label.trim() : "default";
    const label = rawLabel && /^[a-zA-Z0-9._-]{1,64}$/.test(rawLabel) ? rawLabel : null;
    if (!label) {
      return NextResponse.json({ error: "Invalid secret_label (use letters, numbers, ., _, - up to 64 chars)." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const secret = await rotateWebhookSecret(label);
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "webhooks.secret_rotated",
      metadata: { secret_label: label },
    }).catch(() => {});
    return NextResponse.json({ enabled: true, secret }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("POST /api/webhooks/rotate-secret", error);
    return NextResponse.json({ error: "Failed to rotate webhook secret" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
