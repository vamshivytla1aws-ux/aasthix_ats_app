import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";
import { synthesizeApplicationEvidence } from "@/lib/phase3/evidenceSynthesizer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const auth = await requirePermission("interviews.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const url = new URL(request.url);
  const applicationId = parsePositiveInt(url.searchParams.get("application_id"));
  if (!applicationId) {
    return NextResponse.json({ error: "Valid application_id is required" }, { status: 400, headers: NO_STORE });
  }

  const hasTeam = await hasJobTeamTable();
  const scope = applicationAccessPredicate("a", "$2", hasTeam);
  const check = await query(
    `SELECT a.id FROM applications a WHERE a.id = $1 AND (${scope}) LIMIT 1`,
    [applicationId, auth.access.user_id]
  );
  if (check.rowCount === 0) {
    return NextResponse.json({ error: "Application not found" }, { status: 404, headers: NO_STORE });
  }

  const synthesis = await synthesizeApplicationEvidence(applicationId);
  return NextResponse.json({ synthesis }, { headers: NO_STORE });
}
