import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { candidateAccessPredicate, jobAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * GET /api/search?q=term&limit=10
 * Omnisearch across candidates, jobs, and applications.
 * Returns categorized results for the global header search.
 */
export async function GET(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") ?? "").trim();
    const limit = Math.min(Math.max(Number(searchParams.get("limit")) || 6, 1), 20);
    const scopeRaw = (searchParams.get("scope") ?? "all").toLowerCase();
    const scope =
      scopeRaw === "candidates" || scopeRaw === "jobs" || scopeRaw === "applications" || scopeRaw === "clients"
        ? scopeRaw
        : "all";

    if (q.length < 2) {
      return NextResponse.json({ candidates: [], jobs: [], applications: [], clients: [] });
    }

    const isElevated = access.role === "admin" || access.role === "workspace_owner";
    const canCandidates = isElevated || access.permissions["candidates.view"] === true;
    const canJobs = isElevated || access.permissions["jobs.view"] === true;
    const canPipeline = isElevated || access.permissions["pipeline.view"] === true;
    const canClients = isElevated || access.permissions["vendors.view"] === true;

    const wantCandidates = (scope === "all" || scope === "candidates") && canCandidates;
    const wantJobs = (scope === "all" || scope === "jobs") && canJobs;
    const wantApplications = (scope === "all" || scope === "applications") && canPipeline;
    const wantClients = (scope === "all" || scope === "clients") && canClients;

    const uid = access.user_id;
    const pattern = `%${escapeLike(q)}%`;
    const hasTeamTable = await hasJobTeamTable();
    const appAccess = applicationAccessPredicate("a2", "$1", hasTeamTable);

    const candidates = wantCandidates
      ? await query(
          `SELECT c.id, c.full_name, c.email, c.location,
                  CASE WHEN EXISTS (
                    SELECT 1 FROM applications ax
                    WHERE ax.candidate_id = c.id
                      AND ax.stage = 'Selected'
                      AND ${applicationAccessPredicate("ax", "$1", hasTeamTable)}
                  ) THEN 'Placed' ELSE 'Active' END AS status,
                  (
                    SELECT a2.id
                    FROM applications a2
                    WHERE a2.candidate_id = c.id
                      AND ${appAccess}
                    ORDER BY a2.updated_at DESC NULLS LAST, a2.id DESC
                    LIMIT 1
                  ) AS latest_application_id
           FROM candidates c
           WHERE ${candidateAccessPredicate("c", "$1")}
             AND (
               c.full_name ILIKE $2 ESCAPE '\\'
               OR COALESCE(c.email, '') ILIKE $2 ESCAPE '\\'
               OR COALESCE(c.location, '') ILIKE $2 ESCAPE '\\'
               OR COALESCE(c.phone, '') ILIKE $2 ESCAPE '\\'
             )
           ORDER BY c.updated_at DESC NULLS LAST
           LIMIT $3`,
          [uid, pattern, limit]
        )
      : { rows: [] };

    const jobs = wantJobs
      ? await query(
          `SELECT j.id, j.title, j.company, j.status, j.location
           FROM jobs j
           WHERE ${jobAccessPredicate("j", "$1")}
             AND (
               j.title ILIKE $2 ESCAPE '\\'
               OR j.company ILIKE $2 ESCAPE '\\'
               OR j.location ILIKE $2 ESCAPE '\\'
             )
           ORDER BY j.updated_at DESC NULLS LAST
           LIMIT $3`,
          [uid, pattern, limit]
        )
      : { rows: [] };

    const applications = wantApplications
      ? await query(
          `SELECT a.id, a.stage, a.created_at,
                  c.full_name AS candidate_name, c.id AS candidate_id,
                  j.title AS job_title, j.id AS job_id
           FROM applications a
           JOIN candidates c ON c.id = a.candidate_id
           JOIN jobs j ON j.id = a.job_id
           WHERE ${applicationAccessPredicate("a", "$1", hasTeamTable)}
             AND (
               c.full_name ILIKE $2 ESCAPE '\\'
               OR j.title ILIKE $2 ESCAPE '\\'
             )
           ORDER BY a.updated_at DESC NULLS LAST
           LIMIT $3`,
          [uid, pattern, limit]
        )
      : { rows: [] };

    const clients = wantClients
      ? await query(
          `SELECT v.id, v.name, v.website, v.agreement_enabled
           FROM vendors v
           WHERE ($1::boolean OR v.created_by_user_id = $2)
             AND (
               v.name ILIKE $3 ESCAPE '\\'
               OR COALESCE(v.website, '') ILIKE $3 ESCAPE '\\'
             )
           ORDER BY v.name ASC
           LIMIT $4`,
          [isElevated, uid, pattern, limit],
        )
      : { rows: [] };

    return NextResponse.json({
      candidates: candidates.rows,
      jobs: jobs.rows,
      applications: applications.rows,
      clients: clients.rows,
    });
  } catch (error) {
    console.error("search GET", error);
    return NextResponse.json({ error: "Search temporarily unavailable" }, { status: 500 });
  }
}
