import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { currentInterviewAlert } from "@/lib/currentInterviewAlert";
import { formatAtsDateTimeWithZone } from "@/lib/timezones";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type ActivityCenterRow = {
  id: string;
  activity: string;
  type: string;
  candidate: string;
  job: string;
  recruiter: string;
  date: string | null;
  priority: "High" | "Medium" | "Low";
  link: string | null;
};

export async function GET() {
  try {
    const auth = await requirePermission("more_modules.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;
    const recruiter = user.email?.split("@")[0] || "You";
    const ownQueueOnly = user.role !== "workspace_owner" && user.role !== "admin" && user.access_scope !== "all";

    let hasTeamTable = false;
    try {
      await query(`SELECT 1 FROM job_team LIMIT 0`, []);
      hasTeamTable = true;
    } catch {
      // job_team not migrated yet — owner-only queries
    }

    const teamOrOwnerApp = hasTeamTable
      ? `(app.created_by_user_id = $1 OR app.assigned_recruiter_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = app.job_id AND jt.user_id = $1))`
      : `(app.created_by_user_id = $1 OR app.assigned_recruiter_user_id = $1)`;
    const teamOrOwnerJob = hasTeamTable
      ? `(j.created_by_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1))`
      : `j.created_by_user_id = $1`;

    const rows: ActivityCenterRow[] = [];

    const unreadAlerts = await query(
      `
      SELECT
        al.id,
        al.message,
        al.type,
        al.created_at,
        c.full_name AS candidate_name,
        j.title AS job_title,
        app.candidate_id, app.id AS application_id,
        COALESCE(NULLIF(assigned.full_name, ''), NULLIF(creator.full_name, ''), 'Unassigned') AS owner_name
      FROM alerts al
      JOIN applications app ON app.id = al.application_id
      JOIN candidates c ON c.id = app.candidate_id
      JOIN jobs j ON j.id = app.job_id
      LEFT JOIN users assigned ON assigned.id = app.assigned_recruiter_user_id
      LEFT JOIN users creator ON creator.id = app.created_by_user_id
      WHERE al.user_id = $1
        AND al.status = 'unread'
        AND (al.expires_at IS NULL OR al.expires_at > NOW())
        AND ${ownQueueOnly ? teamOrOwnerApp : "TRUE"}
        AND ${currentInterviewAlert("al", "app")}
      ORDER BY al.created_at DESC
      LIMIT 20
      `,
      [user.user_id]
    );

    for (const r of unreadAlerts.rows as Array<{
      id: number;
      message: string;
      type: string;
      application_id: number;
      created_at: string;
      candidate_name: string;
      job_title: string;
      candidate_id: number;
      owner_name: string;
    }>) {
      rows.push({
        id: `alert-${r.id}`,
        activity: r.message,
        type: "Alert",
        candidate: r.candidate_name || "—",
        job: r.job_title || "—",
        recruiter: r.owner_name || recruiter,
        date: r.created_at,
        priority: "High",
        link: r.candidate_id ? `/candidates/${r.candidate_id}?application=${r.application_id}` : null,
      });
    }

    const screening = await query(
      `
      SELECT
        a.id,
        c.full_name AS candidate_name,
        j.title AS job_title,
        a.updated_at,
        a.candidate_id,
        COALESCE(NULLIF(assigned.full_name, ''), NULLIF(creator.full_name, ''), 'Unassigned') AS owner_name
      FROM applications a
      JOIN candidates c ON c.id = a.candidate_id
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN users assigned ON assigned.id = a.assigned_recruiter_user_id
      LEFT JOIN users creator ON creator.id = a.created_by_user_id
      WHERE ${ownQueueOnly ? teamOrOwnerApp.replace(/\bapp\b/g, "a") : "$1::bigint IS NOT NULL"}
        AND a.stage = 'Screening'
      ORDER BY a.updated_at ASC NULLS LAST
      LIMIT 25
      `,
      [user.user_id]
    );

    for (const r of screening.rows as Array<{
      id: number;
      candidate_name: string;
      job_title: string;
      updated_at: string;
      candidate_id: number;
      owner_name: string;
    }>) {
      rows.push({
        id: `screening-${r.id}`,
        activity: "Complete screening review",
        type: "Screening",
        candidate: r.candidate_name || "—",
        job: r.job_title || "—",
        recruiter: r.owner_name,
        date: r.updated_at,
        priority: "Medium",
        link: `/candidates/${r.candidate_id}?application=${r.id}`,
      });
    }

    const interviewFollowups = await query(
      `
      SELECT
        a.id,
        c.full_name AS candidate_name,
        j.title AS job_title,
        a.interview_datetime,
        a.candidate_id,
        COALESCE(NULLIF(assigned.full_name, ''), NULLIF(creator.full_name, ''), 'Unassigned') AS owner_name
      FROM applications a
      JOIN candidates c ON c.id = a.candidate_id
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN users assigned ON assigned.id = a.assigned_recruiter_user_id
      LEFT JOIN users creator ON creator.id = a.created_by_user_id
      WHERE ${ownQueueOnly ? teamOrOwnerApp.replace(/\bapp\b/g, "a") : "$1::bigint IS NOT NULL"}
        AND a.stage = 'Interview'
        AND a.interview_scheduled = true
        AND COALESCE(a.interview_substatus, 'scheduled') = 'scheduled'
        AND a.interview_datetime IS NOT NULL
        AND a.interview_datetime < NOW()
        AND a.interview_datetime > NOW() - INTERVAL '14 days'
      ORDER BY a.interview_datetime DESC
      LIMIT 20
      `,
      [user.user_id]
    );

    for (const r of interviewFollowups.rows as Array<{
      id: number;
      candidate_name: string;
      job_title: string;
      interview_datetime: string;
      candidate_id: number;
      owner_name: string;
    }>) {
      rows.push({
        id: `interview-${r.id}`,
        activity: "Interview follow-up — capture feedback / next steps",
        type: "Interview",
        candidate: r.candidate_name || "—",
        job: r.job_title || "—",
        recruiter: r.owner_name,
        date: r.interview_datetime,
        priority: "High",
        link: `/candidates/${r.candidate_id}?application=${r.id}`,
      });
    }

    const emptyJobs = await query(
      `
      SELECT j.id, j.title, j.company, j.created_at, creator.full_name AS owner_name
      FROM jobs j
      LEFT JOIN applications a ON a.job_id = j.id
      LEFT JOIN users creator ON creator.id = j.created_by_user_id
      WHERE ${ownQueueOnly ? teamOrOwnerJob : "$1::bigint IS NOT NULL"}
        AND LOWER(COALESCE(j.status, 'open')) IN ('open', 'pending approval')
      GROUP BY j.id, j.title, j.company, j.created_at, creator.full_name
      HAVING COUNT(a.id) = 0
      ORDER BY j.created_at DESC
      LIMIT 15
      `,
      [user.user_id]
    );

    for (const r of emptyJobs.rows as Array<{
      id: number;
      title: string;
      company: string;
      owner_name: string;
      created_at: string;
    }>) {
      rows.push({
        id: `job-empty-${r.id}`,
        activity: "No applications yet — promote role or source candidates",
        type: "Pipeline",
        candidate: "—",
        job: `${r.title} (${r.company})`,
        recruiter: r.owner_name || "Unassigned",
        date: r.created_at,
        priority: "Low",
        link: `/jobs/${r.id}`,
      });
    }

    const pr = { High: 0, Medium: 1, Low: 2 };
    const dateSort = (row: ActivityCenterRow) => row.date ? new Date(row.date).getTime() : -Infinity;
    rows.sort((a, b) => {
      const d = pr[a.priority] - pr[b.priority];
      if (d !== 0) return d;
      return dateSort(b) - dateSort(a) || a.id.localeCompare(b.id);
    });

    return NextResponse.json({ activities: rows.map(row => ({ ...row, date: row.date ? formatAtsDateTimeWithZone(row.date) : null })), refreshedAt: new Date().toISOString() });
  } catch (error) {
    console.error("activity-center GET", error);
    return NextResponse.json({ error: "Failed to load activity center" }, { status: 500 });
  }
}
