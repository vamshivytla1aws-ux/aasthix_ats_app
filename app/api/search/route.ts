import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { candidateAccessPredicate, jobAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_QUERY_LEN = 100;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * GET /api/search?q=term&limit=10
 * Omnisearch across candidates, jobs, applications, and clients.
 */
export async function GET(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") ?? "").trim().slice(0, MAX_QUERY_LEN);
    const limitRaw = Number(searchParams.get("limit"));
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 20) : 6;
    const scopeRaw = (searchParams.get("scope") ?? "all").toLowerCase();
    const scope =
      scopeRaw === "candidates" || scopeRaw === "jobs" || scopeRaw === "applications" || scopeRaw === "clients"
        ? scopeRaw
        : "all";

    if (q.length < 2) {
      return NextResponse.json({ candidates: [], jobs: [], applications: [], clients: [] }, { headers: NO_STORE_HEADERS });
    }

    const roleLower = String(access.role || "").toLowerCase();
    const isOwner = roleLower === "workspace_owner" || roleLower === "owner";
    const canCandidates = isOwner || access.permissions["candidates.view"] === true;
    const canJobs = isOwner || access.permissions["jobs.view"] === true;
    const canPipeline = isOwner || access.permissions["pipeline.view"] === true;
    const canClients = isOwner || access.permissions["vendors.view"] === true;

    const wantCandidates = (scope === "all" || scope === "candidates") && canCandidates;
    const wantJobs = (scope === "all" || scope === "jobs") && canJobs;
    const wantApplications = (scope === "all" || scope === "applications") && canPipeline;
    const wantClients = (scope === "all" || scope === "clients") && canClients;

    const uid = access.user_id;
    const pattern = `%${escapeLike(q)}%`;
    const hasTeamTable = wantCandidates || wantApplications ? await hasJobTeamTable() : false;
    const appAccess = applicationAccessPredicate("a2", "$1", hasTeamTable);
    const seeAllClients = isOwner || access.access_scope === "all";

    const [candidates, jobs, applications, clients] = await Promise.all([
      wantCandidates
        ? query(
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
        : Promise.resolve({ rows: [] }),
      wantJobs
        ? query(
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
        : Promise.resolve({ rows: [] }),
      wantApplications
        ? query(
            `SELECT a.id, a.stage, a.created_at,
                    CASE WHEN $4::boolean THEN c.full_name ELSE 'Candidate #' || c.id::text END AS candidate_name,
                    c.id AS candidate_id,
                    CASE WHEN $5::boolean THEN j.title ELSE 'Job #' || j.id::text END AS job_title,
                    j.id AS job_id
             FROM applications a
             JOIN candidates c ON c.id = a.candidate_id
             JOIN jobs j ON j.id = a.job_id
             WHERE ${applicationAccessPredicate("a", "$1", hasTeamTable)}
               AND (
                 ($4::boolean AND c.full_name ILIKE $2 ESCAPE '\\')
                 OR ($5::boolean AND j.title ILIKE $2 ESCAPE '\\')
               )
             ORDER BY a.updated_at DESC NULLS LAST
             LIMIT $3`,
            [uid, pattern, limit, canCandidates, canJobs]
          )
        : Promise.resolve({ rows: [] }),
      wantClients
        ? query(
            `SELECT v.id, v.name, v.website, v.agreement_enabled
             FROM vendors v
             WHERE ($1::boolean OR v.created_by_user_id = $2)
               AND (
                 v.name ILIKE $3 ESCAPE '\\'
                 OR COALESCE(v.website, '') ILIKE $3 ESCAPE '\\'
               )
             ORDER BY v.name ASC
             LIMIT $4`,
            [seeAllClients, uid, pattern, limit],
          )
        : Promise.resolve({ rows: [] }),
    ]);

    return NextResponse.json(
      {
        candidates: candidates.rows,
        jobs: jobs.rows,
        applications: applications.rows,
        clients: clients.rows,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("search GET", error);
    return NextResponse.json({ error: "Search temporarily unavailable" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
