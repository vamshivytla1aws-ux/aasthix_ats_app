import { NextResponse } from "next/server";
import { getWorkspace, importStateSnapshot } from "@/lib/finance/service";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function POST(request: Request) {
  const access = await requirePermission("finance.manage");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > 5_000_000) {
      return NextResponse.json({ error: "Snapshot payload is too large." }, { status: 413, headers: NO_STORE_HEADERS });
    }
    const body = JSON.parse(raw) as { payload?: unknown };
    let payload: Record<string, unknown> = {};
    if (typeof body.payload === "string") {
      payload = JSON.parse(body.payload) as Record<string, unknown>;
    } else if (body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)) {
      payload = body.payload as Record<string, unknown>;
    }
    const workspace = await getWorkspace();
    const result = await importStateSnapshot({
      workspaceId: workspace.id,
      createdByUserId: access.access.user_id,
      payload,
    });
    return NextResponse.json({ result }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("POST /api/finance/import-snapshot", error);
    return NextResponse.json({ error: "Unable to import snapshot." }, { status: 400, headers: NO_STORE_HEADERS });
  }
}
