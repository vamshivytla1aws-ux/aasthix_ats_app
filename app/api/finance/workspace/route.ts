import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { computeDashboardTotals, getWorkspace } from "@/lib/finance/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET() {
  const access = await requirePermission("finance.view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE_HEADERS });
  if (access.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
  try {
    const workspace = await getWorkspace();
    const dashboard = await computeDashboardTotals(workspace.id);
    return NextResponse.json({ workspace, dashboard }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/finance/workspace", error);
    return NextResponse.json({ error: "Failed to load workspace" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
