import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const ACTIVE_JOB_FILTER = "LOWER(COALESCE(j.status, 'Open')) NOT IN ('closed', 'filled', 'on hold', 'draft')";

type AlertType = "ongoing" | "upcoming";
type AlertRow = {
  id: number;
  type: AlertType;
  candidate_full_name: string;
  job_title: string;
  interview_datetime: string | null;
  mins_until?: number | null;
};

function buildMessage(type: AlertType, candidateName: string, minsUntil: number | null | undefined) {
  if (type === "ongoing") {
    return `Interview in progress: ${candidateName}`;
  }
  const mins = Math.max(0, Math.round(Number(minsUntil ?? 0)));
  return `Interview in ${mins} mins: ${candidateName}`;
}

export async function GET() {
  try {
    const auth = await requirePermission("interviews.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;

    const hasTeam = await hasJobTeamTable();
    const result = await query(
      `
      SELECT
        a.id,
        CASE
          WHEN a.interview_datetime BETWEEN (NOW() - INTERVAL '1 hour') AND NOW() THEN 'ongoing'
          ELSE 'upcoming'
        END AS type,
        c.full_name AS candidate_full_name,
        j.title AS job_title,
        a.interview_datetime,
        GREATEST(0, ROUND(EXTRACT(EPOCH FROM (a.interview_datetime - NOW())) / 60))::int AS mins_until
      FROM applications a
      JOIN candidates c ON c.id = a.candidate_id
      JOIN jobs j ON j.id = a.job_id
      WHERE ${applicationAccessPredicate("a", "$1", hasTeam)}
        AND ${ACTIVE_JOB_FILTER}
        AND a.stage = 'Interview'
        AND a.interview_scheduled = true
        AND a.interview_datetime IS NOT NULL
        AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
        AND COALESCE(a.interview_no_show, FALSE) = FALSE
        AND (
          a.interview_datetime BETWEEN (NOW() - INTERVAL '1 hour') AND NOW()
          OR a.interview_datetime BETWEEN NOW() AND (NOW() + INTERVAL '1 hour')
        )
      ORDER BY
        CASE
          WHEN a.interview_datetime BETWEEN (NOW() - INTERVAL '1 hour') AND NOW() THEN 0
          ELSE 1
        END ASC,
        a.interview_datetime ASC
      `,
      [user.user_id]
    );

    const alerts = (result.rows as AlertRow[]).map((row) => {
      const type = row.type;
      const candidateName = String(row.candidate_full_name || "Candidate");
      return {
        id: row.id,
        type,
        candidate_full_name: row.candidate_full_name,
        job_title: row.job_title,
        interview_datetime: row.interview_datetime,
        message: buildMessage(type, candidateName, row.mins_until),
      };
    });

    return NextResponse.json({ alerts }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Error fetching interview alerts", error);
    return NextResponse.json({ error: "Failed to fetch interview alerts" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

