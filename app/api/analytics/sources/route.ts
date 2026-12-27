import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { operationsPeriod, periodPredicate } from "@/lib/operationsPeriod";
import { hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    if (access.permissions["analytics.view"] !== true) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const period = operationsPeriod(new URL(request.url).searchParams);
    if (!period) return NextResponse.json({ error: "Enter a valid date range." }, { status: 400, headers: NO_STORE_HEADERS });

    const isUnscoped = access.role === "workspace_owner" || access.access_scope === "all";
    const uid = access.user_id;
    const hasTeamTable = isUnscoped ? false : await hasJobTeamTable();

    const ownerOrTeam = hasTeamTable
      ? `(j.created_by_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1))`
      : `j.created_by_user_id = $1`;
    const jobWhere = isUnscoped ? "TRUE" : ownerOrTeam;
    const baseParams: (string | number)[] = isUnscoped ? [] : [uid];
    const applicationParams = [...baseParams];
    const dateFilter = periodPredicate("a.created_at", period, applicationParams);

    const srcRes = await query(
      `SELECT
         COALESCE(NULLIF(TRIM(a.source), ''), 'Unknown') AS source,
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE a.stage = 'Screening')::int AS screening,
         COUNT(*) FILTER (WHERE a.stage IN ('Interview', 'Selected') OR a.interview_scheduled = TRUE)::int AS interview,
         COUNT(*) FILTER (WHERE a.stage = 'Selected')::int AS selected,
         COUNT(*) FILTER (WHERE a.stage = 'Rejected')::int AS rejected
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere} ${dateFilter}
       GROUP BY COALESCE(NULLIF(TRIM(a.source), ''), 'Unknown')
       ORDER BY total DESC`,
      applicationParams,
    );

    const offerSignedBySource = new Map<string, number>();
    try {
      const offerRes = await query(
        `SELECT COALESCE(NULLIF(TRIM(a.source), ''), 'Unknown') AS source,
                COUNT(DISTINCT o.id) FILTER (WHERE o.status = 'signed')::int AS offers_signed
         FROM applications a
         JOIN jobs j ON j.id = a.job_id
         LEFT JOIN offers o ON o.application_id = a.id
         WHERE ${jobWhere} ${dateFilter}
         GROUP BY COALESCE(NULLIF(TRIM(a.source), ''), 'Unknown')`,
        applicationParams,
      );
      for (const row of offerRes.rows as Array<{ source: string; offers_signed: number }>) {
        offerSignedBySource.set(String(row.source), Number(row.offers_signed || 0));
      }
    } catch {
      // offers table optional in older environments
    }

    const sources = (srcRes.rows as Array<Record<string, unknown>>).map((r) => {
      const source = r.source as string;
      const total = Number(r.total) || 0;
      const selected = Number(r.selected) || 0;
      const interview = Number(r.interview) || 0;
      const offers_signed = offerSignedBySource.get(source) ?? 0;
      return {
        source,
        total,
        screening: Number(r.screening) || 0,
        interview,
        selected,
        rejected: Number(r.rejected) || 0,
        offers_signed,
        conversion_pct: total > 0 ? Math.round((selected / total) * 100) : 0,
        offer_conversion_pct: total > 0 ? Math.round((offers_signed / total) * 100) : 0,
        interview_pct: total > 0 ? Math.min(100, Math.round((interview / total) * 100)) : 0,
      };
    });

    const candidateRows = await query(
      `SELECT COALESCE(NULLIF(TRIM(c.source), ''), 'Unknown') AS source, COUNT(DISTINCT c.id)::int AS count
       FROM candidates c
       JOIN applications a ON a.candidate_id = c.id
       JOIN jobs j ON j.id = a.job_id
       WHERE ${jobWhere} ${dateFilter}
       GROUP BY COALESCE(NULLIF(TRIM(c.source), ''), 'Unknown')
       ORDER BY count DESC`,
      applicationParams,
    );

    return NextResponse.json({ sources, candidate_sources: candidateRows.rows }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("analytics/sources GET", error);
    return NextResponse.json({ error: "Failed to load source analytics" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
