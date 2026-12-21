import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { query } from "@/lib/db";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("pipeline.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const url = new URL(request.url);
    const rawIds = (url.searchParams.get("ids") || "").split(",");
    const ids = Array.from(
      new Set(rawIds.map((part) => parsePositiveInt(part.trim())).filter((n): n is number => n !== null)),
    ).slice(0, 200);

    if (ids.length === 0) {
      return NextResponse.json({ tests: {} });
    }

    const hasTeam = await hasJobTeamTable();
    const result = await query(
      `
      SELECT DISTINCT ON (st.application_id)
        st.application_id,
        st.id,
        st.status,
        st.expires_at,
        st.submitted_at,
        st.score,
        st.feedback,
        st.strengths,
        st.weaknesses,
        st.quality_flag,
        st.created_at
      FROM screening_tests st
      JOIN applications a ON a.id = st.application_id
      WHERE st.application_id = ANY($1::bigint[])
        AND ${applicationAccessPredicate("a", "$2", hasTeam)}
      ORDER BY st.application_id, st.created_at DESC, st.id DESC
      `,
      [ids, auth.access.user_id],
    );

    const tests: Record<number, Record<string, unknown>> = {};
    for (const row of result.rows as Array<{ application_id: number } & Record<string, unknown>>) {
      tests[Number(row.application_id)] = row;
    }

    return NextResponse.json({ tests });
  } catch (error) {
    console.error("Error batch fetching screening tests", error);
    return NextResponse.json({ error: "Failed to fetch screening tests" }, { status: 500 });
  }
}
