import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { jobAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { getSlaSettings } from "@/lib/slaSettings";
import { ATS_TIMEZONE, atsIsoDate, kolkataLocalToUtcIso } from "@/lib/timezones";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const ACTIVE_JOB_FILTER = "LOWER(COALESCE(j.status, 'Open')) NOT IN ('closed', 'filled', 'on hold', 'draft')";

export async function GET() {
  const access = await getAuthAccess();
  if (!access) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const canInterviews = access.permissions["interviews.view"] === true;
  const canPipeline = access.permissions["pipeline.view"] === true;
  const canApprovals = access.permissions["approvals.manage"] === true;
  const roleLower = String(access.role || "").toLowerCase();
  const isAdminOrOwner = roleLower === "admin" || roleLower === "workspace_owner" || roleLower === "owner";

  const [sla, hasTeam] = await Promise.all([
    canInterviews || canPipeline ? getSlaSettings() : Promise.resolve({ stale_in_stage_days: 7, interview_overdue_hours: 2, source: "default" as const }),
    canInterviews || canPipeline ? hasJobTeamTable() : Promise.resolve(false),
  ]);

  const partialErrors: string[] = [];

  const todayIst = atsIsoDate(Date.now());
  const startOfTodayUtc = kolkataLocalToUtcIso(todayIst, "00:00")!;
  const endOfTodayUtc = new Date(Date.parse(startOfTodayUtc) + 86_400_000).toISOString();

  let interviewsToday = 0;
  let interviewsLive = 0;
  let interviewsOverdueSla = 0;
  let interviewsAwaitingFollowup = 0;
  let agingCount = 0;
  let approvalsCount = 0;
  let approvalItems: Array<{ id: number; job_id: number; job_title: string }> = [];

  await Promise.all([
    canInterviews
      ? query(
          `
          SELECT
            COUNT(*) FILTER (
              WHERE a.interview_datetime >= $2::timestamptz
                AND a.interview_datetime < $3::timestamptz
            )::int AS today_count,
            COUNT(*) FILTER (
              WHERE a.interview_datetime >= NOW() - INTERVAL '1 hour'
                AND a.interview_datetime <= NOW()
            )::int AS live_count,
            COUNT(*) FILTER (
              WHERE a.interview_datetime < NOW() - ($4::int * INTERVAL '1 hour')
            )::int AS overdue_sla_count,
            COUNT(*) FILTER (
              WHERE a.interview_datetime < NOW()
            )::int AS awaiting_followup_count
          FROM applications a
          JOIN jobs j ON j.id = a.job_id
          WHERE ${applicationAccessPredicate("a", "$1", hasTeam)}
            AND ${ACTIVE_JOB_FILTER}
            AND a.stage = 'Interview'
            AND a.interview_scheduled = TRUE
            AND a.interview_datetime IS NOT NULL
            AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
            AND COALESCE(a.interview_no_show, FALSE) = FALSE
          `,
          [access.user_id, startOfTodayUtc, endOfTodayUtc, sla.interview_overdue_hours],
        )
          .then((res) => {
            const row = res.rows[0] as Record<string, unknown> | undefined;
            interviewsToday = Number(row?.today_count ?? 0);
            interviewsLive = Number(row?.live_count ?? 0);
            interviewsOverdueSla = Number(row?.overdue_sla_count ?? 0);
            interviewsAwaitingFollowup = Number(row?.awaiting_followup_count ?? 0);
          })
          .catch((error) => {
            console.error("dashboard/worklist interviews", error);
            partialErrors.push("interviews");
          })
      : Promise.resolve(),
    canPipeline
      ? query(
          `
          SELECT COUNT(*)::int AS cnt
          FROM applications a
          JOIN jobs j ON j.id = a.job_id
          WHERE ${applicationAccessPredicate("a", "$1", hasTeam)}
            AND ${ACTIVE_JOB_FILTER}
            AND a.stage NOT IN ('Selected', 'Rejected', 'Screening Failed')
            AND a.updated_at < NOW() - ($2::int * INTERVAL '1 day')
          `,
          [access.user_id, sla.stale_in_stage_days],
        )
          .then((res) => {
            agingCount = Number(res.rows[0]?.cnt ?? 0);
          })
          .catch((error) => {
            console.error("dashboard/worklist aging", error);
            partialErrors.push("aging");
          })
      : Promise.resolve(),
    canApprovals
      ? query(
          `
          SELECT ar.id, ar.job_id, j.title AS job_title
          FROM approval_requests ar
          JOIN jobs j ON j.id = ar.job_id
          WHERE ar.status = 'pending'
            AND ar.requester_id <> $1::bigint
            AND (ar.approver_id IS NULL OR ar.approver_id = $1::bigint OR $2::boolean)
            AND (${jobAccessPredicate("j", "$1")} OR ar.approver_id = $1::bigint)
          ORDER BY ar.created_at DESC
          LIMIT 6
          `,
          [access.user_id, isAdminOrOwner],
        )
          .then(async (res) => {
            approvalItems = (res.rows as Array<{ id: number; job_id: number; job_title: string }>).map((row) => ({
              id: Number(row.id),
              job_id: Number(row.job_id),
              job_title: String(row.job_title || `Job #${row.job_id}`),
            }));
            if (approvalItems.length < 6) {
              approvalsCount = approvalItems.length;
            } else {
              const cntRes = await query(
                `
                SELECT COUNT(*)::int AS cnt
                FROM approval_requests ar
                JOIN jobs j ON j.id = ar.job_id
                WHERE ar.status = 'pending'
                  AND ar.requester_id <> $1::bigint
                  AND (ar.approver_id IS NULL OR ar.approver_id = $1::bigint OR $2::boolean)
                  AND (${jobAccessPredicate("j", "$1")} OR ar.approver_id = $1::bigint)
                `,
                [access.user_id, isAdminOrOwner],
              );
              approvalsCount = Number(cntRes.rows[0]?.cnt ?? approvalItems.length);
            }
          })
          .catch((error: unknown) => {
            if ((error as { code?: string })?.code === "42P01") {
              approvalsCount = 0;
              approvalItems = [];
              return;
            }
            console.error("dashboard/worklist approvals", error);
            partialErrors.push("approvals");
          })
      : Promise.resolve(),
  ]);

  return NextResponse.json(
    {
      timezone: ATS_TIMEZONE,
      generated_at: new Date().toISOString(),
      interviews: {
        allowed: canInterviews,
        today: interviewsToday,
        live: interviewsLive,
        overdue_sla: interviewsOverdueSla,
        awaiting_followup: interviewsAwaitingFollowup,
        overdue_hours_threshold: sla.interview_overdue_hours,
      },
      aging: {
        allowed: canPipeline,
        count: agingCount,
        threshold_days: sla.stale_in_stage_days,
      },
      approvals: {
        allowed: canApprovals,
        count: approvalsCount,
        items: approvalItems.slice(0, 5),
      },
      partial_errors: partialErrors,
    },
    { headers: NO_STORE_HEADERS },
  );
}
