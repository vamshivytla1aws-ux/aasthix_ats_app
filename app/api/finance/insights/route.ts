import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { getFinanceInsights } from "@/lib/finance/insights";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET() {
  const auth = await requirePermission("finance.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  try {
    const insights = await getFinanceInsights();
    return NextResponse.json({ insights }, { headers: NO_STORE });
  } catch (err) {
    console.error("GET /api/finance/insights", err);
    return NextResponse.json({ error: "Failed to load finance insights" }, { status: 500, headers: NO_STORE });
  }
}
