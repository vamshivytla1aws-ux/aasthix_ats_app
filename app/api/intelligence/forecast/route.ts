import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { getForecastCapacity, getForecastFillDates, getForecastOverview } from "@/lib/phase3/forecast";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const auth = await requirePermission("analytics.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  try {
    const url = new URL(request.url);
    const scenario = {
      sourcing_uplift: Number(url.searchParams.get("sourcing_uplift") ?? 0),
      recruiter_capacity_delta: Number(url.searchParams.get("capacity_delta") ?? 0),
      sla_strictness_multiplier: Number(url.searchParams.get("sla_multiplier") ?? 1),
    };

    const [overview, fillDates, capacity] = await Promise.all([
      getForecastOverview(scenario),
      getForecastFillDates(scenario),
      getForecastCapacity(scenario),
    ]);

    return NextResponse.json(
      {
        overview,
        fill_dates: fillDates,
        capacity,
      },
      { headers: NO_STORE }
    );
  } catch (err) {
    console.error("GET /api/intelligence/forecast", err);
    return NextResponse.json({ error: "Failed to compute forecast" }, { status: 500, headers: NO_STORE });
  }
}
