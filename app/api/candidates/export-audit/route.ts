import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("candidates.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const body = (await request.json().catch(() => ({}))) as { count?: unknown; filters?: Record<string, unknown> };
    const count = Number.isFinite(Number(body.count)) ? Math.max(0, Math.floor(Number(body.count))) : 0;

    await writeAuditLog({
      actorUserId: Number(auth.access.user_id),
      action: "candidates.csv.export",
      metadata: {
        exported_count: count,
        filters: body.filters && typeof body.filters === "object" ? body.filters : {},
      },
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("candidates/export-audit", error);
    return NextResponse.json({ error: "Failed to record export audit" }, { status: 500 });
  }
}
