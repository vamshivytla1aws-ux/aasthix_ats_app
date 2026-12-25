import { atsIsoDate, kolkataLocalToUtcIso } from "@/lib/timezones";

export const INTERVIEWS_LIST_KEY = "/api/applications?interview_overview=1";
export const INTERVIEW_PRESETS = ["all", "scheduled", "upcoming", "today", "this_week", "overdue", "completed", "followup", "no_show", "rejected"] as const;
export type InterviewPreset = typeof INTERVIEW_PRESETS[number];
type InterviewRow = {
  stage: string;
  interview_datetime?: string | null;
  interview_scheduled?: boolean | null;
  interview_substatus?: string | null;
  interview_no_show?: boolean | null;
};

export function interviewMatchesPreset(row: InterviewRow, preset: InterviewPreset, now: number) {
  if (preset === "all") return true;
  if (preset === "completed" || preset === "followup") return row.interview_substatus === "completed_followup";
  if (preset === "no_show") return row.interview_substatus === "no_show" || Boolean(row.interview_no_show);
  if (preset === "rejected") return row.stage === "Rejected";
  const time = scheduledInterviewTime(row);
  if (time === null) return false;
  if (preset === "scheduled") return true;
  if (preset === "overdue") return time < now;
  if (preset === "upcoming") return time >= now && time <= now + 3_600_000;
  const date = atsIsoDate(now);
  const start = Date.parse(kolkataLocalToUtcIso(date, "00:00")!);
  const days = preset === "today" ? 1 : 7;
  return time >= start && time < start + days * 86_400_000;
}

export function scheduledInterviewTime(row: InterviewRow) {
  if (row.stage !== "Interview" || !row.interview_scheduled || !row.interview_datetime ||
      Boolean(row.interview_no_show) ||
      (row.interview_substatus && row.interview_substatus !== "scheduled")) return null;
  const time = Date.parse(row.interview_datetime);
  return Number.isFinite(time) ? time : null;
}
