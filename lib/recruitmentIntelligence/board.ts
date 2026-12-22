import type { AuthAccess } from "../rbac";
import { scheduledInterviewTime } from "../interviewWorklist";
import { indiaTime, offsetDay } from "./domain";
import { stripBotMention } from "./question";
import type { Sql } from "./sync";

const stages = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"];
export const interviewCountPeriods = ["today", "tomorrow", "yesterday", "this week", "next week", "last week", "this month"] as const;
export type BoardQuestion = { kind: "interviews"; time: typeof interviewCountPeriods[number] }
  | { kind: "pipeline"; stage?: string };

export function boardQuestion(text: string): BoardQuestion | null {
  const question = stripBotMention(text).toLowerCase().replace(/\s+/g, " ").replace(/[?!.]+$/, "");
  const interview = /^(?:please )?(?:(?:(?:tell|show|give) me |(?:can|could) you (?:tell|show|give) me )?(?:how many(?: job)? interviews(?: (?:are|were|do we have|have been))?(?: (?:scheduled|booked|on the (?:board|calendar)))?|(?:the )?(?:number|count) of (?:scheduled )?interviews)|(?:are there|do we have) any interviews(?: scheduled)?)(?: (?:for|on))? (today|tomorrow|yesterday|this week|next week|last week|this month)(?: (?:on|in) the (?:ATS |interview )?(?:board|calendar))?(?: please)?$/i.exec(question);
  const time = interviewCountPeriods.find(period => period === interview?.[1]);
  if (time) return { kind: "interviews", time };
  if (/^(?:show(?: me)? |what is |what's )?(?:the )?(?:ATS |kanban )?pipeline (?:counts|breakdown|stage counts)$/i.test(question)) return { kind: "pipeline" };
  const stage = /^how many (?:applications|candidates) (?:are )?(?:in (?:the )?)?(applied|screening(?: failed)?|interview|selected|rejected)(?: (?:stage|column))?(?: on the (?:ATS |kanban )?board)?$/i.exec(question)?.[1];
  return stage ? { kind: "pipeline", stage: stages.find(value => value.toLowerCase() === stage) } : null;
}

export const canReadBoard = (access: AuthAccess, question: BoardQuestion) =>
  access.permissions["pipeline.view"] && (question.kind !== "interviews" || access.permissions["interviews.view"]);

export async function boardAnswer(db: Sql, question: BoardQuestion, askedAt: Date) {
  if (question.kind === "pipeline") {
    const counts = await db.query(`SELECT a.stage,COUNT(*)::int AS count FROM applications a
      JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id
      WHERE a.stage=ANY($1::text[]) GROUP BY a.stage`, [question.stage ? [question.stage] : stages]);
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
  const result = await db.query(`SELECT a.stage,a.interview_scheduled,a.interview_datetime::text,a.interview_substatus
    FROM applications a JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id
    WHERE a.stage='Interview' AND a.interview_scheduled
      AND a.interview_datetime >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND a.interview_datetime < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata')`, [from, to]);
  const count = result.rows.filter(row => scheduledInterviewTime(row) !== null).length;
  const label = from === to ? from : `${from} to ${to}`;
  return `Aasthix AI · ATS interviews · ${label} (IST)\n${count} ${count === 1 ? "interview" : "interviews"} scheduled on the ATS board.`;
}
