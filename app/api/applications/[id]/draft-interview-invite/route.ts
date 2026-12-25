import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { fetchApplicationCardRow } from "@/lib/applicationCard";
import { requirePermission } from "@/lib/rbac";
import { applicationEditPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { draftInterviewInviteWithAi } from "@/lib/interviewInviteDraft";
import { parsePositiveInt, sanitizeHttpUrl } from "@/lib/security";
import { ATS_TIMEZONE_LABEL, formatInAtsTimezone } from "@/lib/timezones";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseEmails(raw: unknown) {
  if (typeof raw !== "string") return [] as string[];
  return Array.from(
    new Set(
      raw
        .split(/[,;\n]+/)
        .map((part) => part.trim().toLowerCase())
        .filter((part) => EMAIL_RE.test(part))
    )
  ).slice(0, 25);
}

function normalizeDurationMinutes(raw: unknown) {
  const value = Number(raw);
  return value === 15 || value === 30 || value === 45 || value === 60 ? value : 60;
}

export async function POST(request: Request, context: { params: { id: string } }) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;

    const applicationId = parsePositiveInt(context.params.id);
    if (!applicationId) {
      return NextResponse.json({ error: "Invalid application id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const body = (await request.json().catch(() => null)) as {
      interviewDatetime?: unknown;
      meetingMode?: unknown;
      meetingLocation?: unknown;
      panelEmails?: unknown;
      notes?: unknown;
      meetLink?: unknown;
      isReschedule?: unknown;
      durationMinutes?: unknown;
    } | null;

    const rawDt = typeof body?.interviewDatetime === "string" ? body.interviewDatetime.trim() : "";
    if (!rawDt || Number.isNaN(Date.parse(rawDt))) {
      return NextResponse.json({ error: "Valid interviewDatetime is required." }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const hasTeam = await hasJobTeamTable();
    const editCheck = await query(
      `SELECT 1 FROM applications a WHERE a.id = $1 AND ${applicationEditPredicate("a", "$2", hasTeam)} LIMIT 1`,
      [applicationId, user.user_id]
    );
    if (!editCheck.rowCount) {
      return NextResponse.json({ error: "Application not found or read-only." }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const row = await fetchApplicationCardRow(applicationId, user.user_id);
    if (!row) {
      return NextResponse.json({ error: "Application not found or not accessible." }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const jobId = Number(row.job_id);
    let jdExcerpt = "";
    if (Number.isFinite(jobId) && jobId > 0) {
      const jdRes = await query(`SELECT COALESCE(description, '') AS description FROM jobs WHERE id = $1 LIMIT 1`, [jobId]);
      jdExcerpt = String((jdRes.rows?.[0] as { description?: string } | undefined)?.description ?? "").slice(0, 4000);
    }

    const draft = await draftInterviewInviteWithAi({
      candidateName: typeof row.candidate_full_name === "string" ? row.candidate_full_name : null,
      candidateEmail: typeof row.candidate_email === "string" ? row.candidate_email : null,
      jobTitle: typeof row.job_title === "string" ? row.job_title : null,
      company: typeof row.job_company === "string" ? row.job_company : null,
      jobLocation: typeof row.job_location === "string" ? row.job_location : null,
      jdExcerpt,
      interviewDateTimeLabel: formatInAtsTimezone(rawDt),
      timezoneLabel: ATS_TIMEZONE_LABEL,
      meetingMode: typeof body?.meetingMode === "string" ? body.meetingMode.slice(0, 60) : null,
      meetingLocation: typeof body?.meetingLocation === "string" ? body.meetingLocation.slice(0, 500) : null,
      meetLink: sanitizeHttpUrl(body?.meetLink),
      panelEmails: parseEmails(body?.panelEmails),
      durationLabel: `${normalizeDurationMinutes(body?.durationMinutes)} minutes`,
      recruiterName: typeof row.assigned_recruiter_name === "string" ? row.assigned_recruiter_name : null,
      notes: typeof body?.notes === "string" ? body.notes.slice(0, 1500) : null,
      isReschedule: Boolean(body?.isReschedule),
    });

    return NextResponse.json(
      {
        subject: draft.subject,
        body: draft.body,
        source: draft.source,
        defaultTo: typeof row.candidate_email === "string" ? row.candidate_email : "",
        defaultCc: parseEmails(body?.panelEmails),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error("POST /api/applications/[id]/draft-interview-invite", error);
    return NextResponse.json({ error: "Failed to draft interview invite." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
