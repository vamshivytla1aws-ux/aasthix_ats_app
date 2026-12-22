import { toCsv } from "../hrms/csv";
import { query } from "../db";
import { indiaTime } from "./domain";
import type { Sql } from "./sync";

export const RECRUITER_SHEET_HEADERS = [
  "S.No",
  "Date",
  "Recruiter Name",
  "Client",
  "Role",
  "Location",
  "Candidate Name",
  "Email",
  "Contact",
  "Current CTC",
  "Expected CTC",
  "Notice Period",
  "Client Feedback",
] as const;

export const RECRUITER_FEEDBACK_DROPDOWNS = [
  "Submitted",
  "Pending Feedback",
  "Screening",
  "Screening Reject",
  "Interview Scheduled",
  "Interview Completed",
  "L1 Cleared",
  "L1 Rejected",
  "L2 Scheduled",
  "L2 Cleared",
  "L2 Rejected",
  "HR Round",
  "On Hold",
  "Selected",
  "Offer Pending",
  "Offer Released",
  "Offer Accepted",
  "Offer Declined",
  "Joining Pending",
  "Joined",
  "No Show",
  "Withdrawn",
  "Rejected",
] as const;

export function buildRecruiterSheetTemplateCsv(today = indiaTime(new Date()).day) {
  const ddmmyyyy = `${today.slice(8, 10)}-${today.slice(5, 7)}-${today.slice(0, 4)}`;
  const rows: Record<string, string>[] = [
    {
      "S.No": "001",
      Date: ddmmyyyy,
      "Recruiter Name": "Recruiter Example",
      Client: "Sample Client Pvt Ltd",
      Role: "Senior Full Stack Engineer",
      Location: "Hyderabad",
      "Candidate Name": "Sample Candidate One",
      Email: "candidate1@example.com",
      Contact: "9876543210",
      "Current CTC": "12 LPA",
      "Expected CTC": "16 LPA",
      "Notice Period": "15 days",
      "Client Feedback": "Submitted",
    },
    {
      "S.No": "002",
      Date: ddmmyyyy,
      "Recruiter Name": "Recruiter Example",
      Client: "Sample Client Pvt Ltd",
      Role: "React Native Developer",
      Location: "Bengaluru",
      "Candidate Name": "Sample Candidate Two",
      Email: "candidate2@example.com",
      Contact: "9876543211",
      "Current CTC": "10 LPA",
      "Expected CTC": "14 LPA",
      "Notice Period": "Immediate",
      "Client Feedback": "L1 cleared, L2 pending",
    },
  ];
  return "\uFEFF" + toCsv(rows);
}

export type DailyActivityRow = {
  user_id: number;
  recruiter: string;
  email: string;
  candidates_added: number;
  submissions: number;
  stage_moves: number;
  screening_sent: number;
  interviews_scheduled: number;
  interviews_completed: number;
  selected: number;
  emails_sent: number;
};

async function safeCountMap(
  db: Sql,
  sql: string,
  params: unknown[]
): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  try {
    const res = await db.query(sql, params);
    for (const row of res.rows) {
      const id = Number(row.user_id);
      if (Number.isFinite(id)) map.set(id, Number(row.count ?? 0));
    }
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== "42P01" && code !== "42703") throw error;
  }
  return map;
}

export async function getDailyRecruiterActivity(
  input: { from: string; to: string; all: boolean; userId: number; db?: Sql }
): Promise<{ from: string; to: string; rows: DailyActivityRow[]; totals: Omit<DailyActivityRow, "user_id" | "recruiter" | "email"> }> {
  const db = input.db ?? { query };
  const usersRes = await db.query(
    `SELECT id, full_name, email
     FROM users
     WHERE COALESCE(is_active, TRUE) = TRUE
       AND email <> 'recruitment-bot@aasthix.invalid'
       AND ($1::boolean OR id = $2::bigint)
     ORDER BY full_name ASC`,
    [input.all, input.userId]
  );

  const bounds = [input.from, input.to];
  const [candidatesAdded, submissions, stageMoves, screeningSent, interviewsScheduled, interviewsCompleted, selected, emailsSent] =
    await Promise.all([
      safeCountMap(
        db,
        `SELECT created_by_user_id AS user_id, COUNT(*)::int AS count FROM candidates
         WHERE created_by_user_id IS NOT NULL
           AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
      safeCountMap(
        db,
        `SELECT COALESCE(created_by_user_id, assigned_recruiter_user_id) AS user_id, COUNT(*)::int AS count FROM applications
         WHERE COALESCE(created_by_user_id, assigned_recruiter_user_id) IS NOT NULL
           AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
      safeCountMap(
        db,
        `SELECT changed_by_user_id AS user_id, COUNT(*)::int AS count FROM application_stage_history
         WHERE changed_by_user_id IS NOT NULL
           AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
      safeCountMap(
        db,
        `SELECT created_by_user_id AS user_id, COUNT(*)::int AS count FROM screening_tests
         WHERE created_by_user_id IS NOT NULL
           AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
      safeCountMap(
        db,
        `SELECT assigned_recruiter_user_id AS user_id, COUNT(*)::int AS count FROM applications
         WHERE assigned_recruiter_user_id IS NOT NULL
           AND interview_scheduled = TRUE
           AND interview_datetime >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND interview_datetime < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
      safeCountMap(
        db,
        `SELECT assigned_recruiter_user_id AS user_id, COUNT(*)::int AS count FROM applications
         WHERE assigned_recruiter_user_id IS NOT NULL
           AND (COALESCE(to_jsonb(applications)->>'interview_substatus','') = 'completed_followup'
                OR COALESCE(to_jsonb(applications)->>'interview_round_status','') = 'completed')
           AND COALESCE((to_jsonb(applications)->>'interview_completed_at')::timestamptz, updated_at) >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND COALESCE((to_jsonb(applications)->>'interview_completed_at')::timestamptz, updated_at) < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
      safeCountMap(
        db,
        `SELECT COALESCE(assigned_recruiter_user_id, created_by_user_id) AS user_id, COUNT(*)::int AS count FROM applications
         WHERE COALESCE(assigned_recruiter_user_id, created_by_user_id) IS NOT NULL
           AND COALESCE(stage, status) IN ('Selected', 'Hired', 'Joined')
           AND updated_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND updated_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
      safeCountMap(
        db,
        `SELECT actor_user_id AS user_id, COUNT(*)::int AS count FROM app_audit_events
         WHERE actor_user_id IS NOT NULL
           AND lower(action) LIKE '%email%'
           AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
           AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
         GROUP BY 1`,
        bounds
      ),
    ]);

  const totals = {
    candidates_added: 0,
    submissions: 0,
    stage_moves: 0,
    screening_sent: 0,
    interviews_scheduled: 0,
    interviews_completed: 0,
    selected: 0,
    emails_sent: 0,
  };

  const rows: DailyActivityRow[] = usersRes.rows
    .map((u) => {
      const id = Number(u.id);
      const row: DailyActivityRow = {
        user_id: id,
        recruiter: String(u.full_name),
        email: String(u.email),
        candidates_added: candidatesAdded.get(id) ?? 0,
        submissions: submissions.get(id) ?? 0,
        stage_moves: stageMoves.get(id) ?? 0,
        screening_sent: screeningSent.get(id) ?? 0,
        interviews_scheduled: interviewsScheduled.get(id) ?? 0,
        interviews_completed: interviewsCompleted.get(id) ?? 0,
        selected: selected.get(id) ?? 0,
        emails_sent: emailsSent.get(id) ?? 0,
      };
      return row;
    })
    .filter((r) => {
      const sum = r.candidates_added + r.submissions + r.stage_moves + r.screening_sent + r.interviews_scheduled + r.interviews_completed + r.selected + r.emails_sent;
      return !input.all || sum > 0;
    });

  for (const r of rows) {
    totals.candidates_added += r.candidates_added;
    totals.submissions += r.submissions;
    totals.stage_moves += r.stage_moves;
    totals.screening_sent += r.screening_sent;
    totals.interviews_scheduled += r.interviews_scheduled;
    totals.interviews_completed += r.interviews_completed;
    totals.selected += r.selected;
    totals.emails_sent += r.emails_sent;
  }

  return { from: input.from, to: input.to, rows, totals };
}

export function dailyActivityToCsv(from: string, to: string, rows: DailyActivityRow[]) {
  if (!rows.length) {
    return "\uFEFF" + toCsv([{ "From (IST)": from, "To (IST)": to, Recruiter: "No activity recorded", Email: "", "Candidates Added": 0, Submissions: 0, "Stage Moves": 0, "Screening Sent": 0, "Interviews Scheduled": 0, "Interviews Completed": 0, Selected: 0, "Emails Sent": 0 }]);
  }
  return "\uFEFF" + toCsv(
    rows.map((r) => ({
      "From (IST)": from,
      "To (IST)": to,
      Recruiter: r.recruiter,
      Email: r.email,
      "Candidates Added": r.candidates_added,
      Submissions: r.submissions,
      "Stage Moves": r.stage_moves,
      "Screening Sent": r.screening_sent,
      "Interviews Scheduled": r.interviews_scheduled,
      "Interviews Completed": r.interviews_completed,
      Selected: r.selected,
      "Emails Sent": r.emails_sent,
    }))
  );
}
