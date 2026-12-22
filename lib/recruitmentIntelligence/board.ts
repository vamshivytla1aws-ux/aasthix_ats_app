import type { AuthAccess } from "../rbac";
import { scheduledInterviewTime } from "../interviewWorklist";
import { formatAtsTime } from "../timezones";
import { indiaTime, offsetDay } from "./domain";
import { stripBotMention } from "./question";
import type { Sql } from "./sync";

const stages = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"];
export const interviewCountPeriods = ["today", "tomorrow", "yesterday", "this week", "next week", "last week", "this month"] as const;
export type BoardQuestion = { kind: "interviews"; time: typeof interviewCountPeriods[number]; roster?: boolean; job?: string }
  | { kind: "pipeline"; stage?: string; job?: string; roster?: boolean; recruiter?: string };

export function boardQuestion(text: string): BoardQuestion | null {
  const question = stripBotMention(text).toLowerCase().replace(/\s+/g, " ").replace(/[?!.]+$/, "");
  const interview = /^(?:please )?(?:(?:(?:tell|show|give) me |(?:can|could) you (?:tell|show|give) me )?(?:how many(?: job)? interviews(?: (?:are|were|do we have|have been))?(?: (?:scheduled|booked|on the (?:board|calendar)))?|(?:the )?(?:number|count) of (?:scheduled )?interviews)|(?:are there|do we have) any interviews(?: scheduled)?)(?: (?:for|on))? (today|tomorrow|yesterday|this week|next week|last week|this month)(?: (?:on|in) the (?:ATS |interview )?(?:board|calendar))?(?: please)?$/i.exec(question);
  const time = interviewCountPeriods.find(period => period === interview?.[1]);
  if (time) return { kind: "interviews", time };
  const rosterTime = interviewCountPeriods.find(period => new RegExp(`\\b${period === "today" ? "toda(?:y)?" : period}\\b`).test(question));
  const roster = /^(?:who (?:has|have) interviews|which candidates have interviews|(?:list|show)(?: me)? (?:the )?(?:scheduled )?interviews|how many interviews and who (?:is|are) the recruiters?(?: for each)?|who are the candidates and recruiters for each(?: for)? interviews)(?: (?:on|for))? (today|toda|tomorrow|yesterday|this week|next week|last week|this month)$/i.test(question);
  if (rosterTime && roster) return { kind: "interviews", time: rosterTime, roster: true };
  if (/^(?:show(?: me)? |what is |what's )?(?:the )?(?:ATS |kanban )?pipeline (?:counts|breakdown|stage counts)$/i.test(question)) return { kind: "pipeline" };
  const stage = /^how many (?:applications|candidates) (?:are )?(?:in (?:the )?)?(applied|screening(?: failed)?|interview|selected|rejected)(?: (?:stage|column))?(?: on the (?:ATS |kanban )?board)?$/i.exec(question)?.[1];
  return stage ? { kind: "pipeline", stage: stages.find(value => value.toLowerCase() === stage) } : null;
}

export function isRosterFollowUp(text: string) {
  return /^(?:and )?(?:(?:who (?:are|were) (?:they|the candidates|the recruiters)|which candidates|(?:list|show|give|tell) (?:me )?(?:the |their )?(?:names|candidates|recruiters))\b|who (?:owns|is assigned to) each\b)/i.test(stripBotMention(text)) &&
    /\b(?:each|they|their|those|names)\b/i.test(text);
}

export const canReadBoard = (access: AuthAccess, question: BoardQuestion) =>
  access.permissions["pipeline.view"] && (question.kind !== "interviews" || access.permissions["interviews.view"]);

export async function boardAnswer(db: Sql, question: BoardQuestion, askedAt: Date) {
  if (question.kind === "pipeline") {
    const counts = await db.query(`SELECT a.stage,COUNT(*)::int AS count FROM applications a
      JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id
      LEFT JOIN users recruiter ON recruiter.id=a.assigned_recruiter_user_id
      WHERE a.stage=ANY($1::text[]) AND ($2::text IS NULL OR strpos(lower(j.title||' '||j.company),lower($2))>0)
      AND ($3::text IS NULL OR strpos(lower(recruiter.full_name),lower($3))>0)
      GROUP BY a.stage`, [question.stage ? [question.stage] : stages, question.job ?? null, question.recruiter ?? null]);
    if (question.roster) {
      const rows = await db.query(`SELECT c.full_name AS candidate,j.title,a.stage,recruiter.full_name AS recruiter
        FROM applications a JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id
        LEFT JOIN users recruiter ON recruiter.id=a.assigned_recruiter_user_id
        WHERE a.stage=ANY($1::text[]) AND ($2::text IS NULL OR strpos(lower(j.title||' '||j.company),lower($2))>0)
        AND ($3::text IS NULL OR strpos(lower(recruiter.full_name),lower($3))>0)
        ORDER BY a.updated_at DESC,a.id DESC LIMIT 12`, [question.stage ? [question.stage] : stages, question.job ?? null, question.recruiter ?? null]);
      const total = counts.rows.reduce((sum,row) => sum + Number(row.count), 0);
      return [`Aasthix AI · ATS pipeline · ${total} matching applications`, ...rows.rows.map(row => `${clean(row.candidate)} · ${clean(row.title)} · ${clean(row.stage)} · ${clean(row.recruiter ?? "Unassigned")}`), ...(total > rows.rows.length ? ["Showing the first 12. Open Pipeline for the full list."] : [])].join("\n");
    }
    return ["Aasthix AI · ATS pipeline · Current board", ...(question.stage ? [question.stage] : stages).map(stage =>
      `${stage} · ${counts.rows.find(row => row.stage === stage)?.count ?? 0} applications`)].join("\n");
  }
  const { day, weekday } = indiaTime(askedAt);
  let from = day;
  let to = day;
  if (question.time === "tomorrow" || question.time === "yesterday") from = to = offsetDay(day, question.time === "tomorrow" ? 1 : -1);
  if (question.time.endsWith("week")) {
    const monday = offsetDay(day, -((weekday + 6) % 7));
    from = offsetDay(monday, question.time === "next week" ? 7 : question.time === "last week" ? -7 : 0);
    to = offsetDay(from, 6);
  }
  if (question.time === "this month") {
    from = `${day.slice(0, 7)}-01`;
    const nextMonth = new Date(`${from}T00:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 0);
    to = nextMonth.toISOString().slice(0, 10);
  }
  const result = await db.query(`SELECT a.stage,a.interview_scheduled,a.interview_datetime,a.interview_substatus,
    c.full_name AS candidate,j.title,recruiter.full_name AS recruiter,COUNT(*) OVER()::int AS total
    FROM applications a JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id
    LEFT JOIN users recruiter ON recruiter.id=a.assigned_recruiter_user_id
    WHERE a.stage='Interview' AND a.interview_scheduled
      AND COALESCE(a.interview_substatus,'') IN ('','scheduled')
      AND a.interview_datetime >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND a.interview_datetime < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND ($3::text IS NULL OR strpos(lower(j.title||' '||j.company),lower($3))>0)
    ORDER BY a.interview_datetime,a.id LIMIT 12`, [from, to, question.job ?? null]);
  const rows = result.rows.filter(row => scheduledInterviewTime({ ...row, interview_datetime: new Date(row.interview_datetime).toISOString() }) !== null);
  const count = Number(rows[0]?.total ?? 0);
  const label = from === to ? from : `${from} to ${to}`;
  const answer = `Aasthix AI · ATS interviews · ${label} (IST)\n${count} ${count === 1 ? "interview" : "interviews"} scheduled on the ATS board.`;
  if (!question.roster) return answer;
  return [answer, ...rows.map(row => `${from === to ? formatAtsTime(row.interview_datetime) : new Intl.DateTimeFormat("en-IN", {timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}).format(new Date(row.interview_datetime))} · Candidate: ${clean(row.candidate)} · Recruiter: ${clean(row.recruiter ?? "Unassigned")} · Role: ${clean(row.title)}`), ...(count > rows.length ? ["Showing the first 12. Open Interviews for the full schedule."] : [])].join("\n");
}

export const clean = (value: unknown) => String(value ?? "").replace(/[\s@]+/g, " ").trim().slice(0, 110);
