import { z } from "zod";
import { query } from "../db";
import { indiaTime, offsetDay } from "./domain";
import { readable, type Report } from "./report";
import type { Sql } from "./sync";

export const hourlyScheduleSchema = z
  .object({
    enabled: z.boolean(),
    startHour: z.number().int().min(0).max(23),
    endHour: z.number().int().min(0).max(23),
    weekdaysOnly: z.boolean(),
    skipIfNoChange: z.boolean(),
    sendToRecruiting: z.boolean(),
    includeAtsDelta: z.boolean(),
    excludedDates: z
      .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
      .max(100)
      .default([]),
  })
  .strict()
  .refine((v) => v.endHour >= v.startHour, { message: "End hour must be on or after start hour." });

export type HourlySchedule = {
  enabled: boolean;
  start_hour: number;
  end_hour: number;
  weekdays_only: boolean;
  skip_if_no_change: boolean;
  send_to_recruiting: boolean;
  include_ats_delta: boolean;
  excluded_dates: string[];
};

export const DEFAULT_HOURLY_SCHEDULE: HourlySchedule = {
  enabled: false,
  start_hour: 9,
  end_hour: 21,
  weekdays_only: true,
  skip_if_no_change: true,
  send_to_recruiting: true,
  include_ats_delta: false,
  excluded_dates: [],
};

export type HourlySlot = {
  key: string;
  kind: "morning" | "hourly" | "eod";
  hour: number;
  label: string;
  windowFrom: string | null;
  windowTo: string | null;
};

export type HourlyDelta = {
  newSubmissions: number;
  statusChanges: number;
  breakdown: Array<{ status: string; count: number }>;
  windowLabel: string;
};

export type AtsDailyDelta = {
  interviewsToday: number;
  stageMovesToday: number;
};

const pad2 = (n: number) => String(n).padStart(2, "0");

export async function loadHourlySchedule(db: Sql = { query }): Promise<HourlySchedule> {
  try {
    const res = await db.query("SELECT * FROM recruitment_hourly_schedule WHERE id = 1");
    const row = res.rows[0];
    if (!row) return DEFAULT_HOURLY_SCHEDULE;
    return {
      enabled: Boolean(row.enabled),
      start_hour: Number(row.start_hour ?? 9),
      end_hour: Number(row.end_hour ?? 21),
      weekdays_only: Boolean(row.weekdays_only),
      skip_if_no_change: Boolean(row.skip_if_no_change),
      send_to_recruiting: Boolean(row.send_to_recruiting),
      include_ats_delta: Boolean(row.include_ats_delta),
      excluded_dates: Array.isArray(row.excluded_dates) ? row.excluded_dates.map(String) : [],
    };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P01" || code === "42703") return DEFAULT_HOURLY_SCHEDULE;
    throw error;
  }
}

export function scheduledHourlySlot(config: HourlySchedule, now: Date): HourlySlot | null {
  if (!config.enabled) return null;
  const { day, weekday, time } = indiaTime(now);
  if (config.weekdays_only && (weekday === 0 || weekday === 6)) return null;
  if (config.excluded_dates.includes(day)) return null;
  const hour = Number(time.slice(0, 2));
  const minute = Number(time.slice(3, 5));
  if (hour < config.start_hour || hour > config.end_hour || minute >= 50) return null;

  if (hour === config.start_hour) {
    return {
      key: `${day}:morning`,
      kind: "morning",
      hour,
      label: "Morning Sheet kickoff",
      windowFrom: null,
      windowTo: null,
    };
  }
  if (hour === config.end_hour) {
    return {
      key: `${day}:eod`,
      kind: "eod",
      hour,
      label: "End-of-day Sheet report",
      windowFrom: null,
      windowTo: null,
    };
  }
  const prevHour = pad2(hour - 1);
  const currHour = pad2(hour);
  return {
    key: `${day}:hourly:${currHour}`,
    kind: "hourly",
    hour,
    label: `Hourly Sheet update (${prevHour}:00–${currHour}:00 IST)`,
    windowFrom: `${day}T${prevHour}:00:00+05:30`,
    windowTo: `${day}T${currHour}:00:00+05:30`,
  };
}

export function nextHourlyRunLabel(config: HourlySchedule, now = new Date()): string {
  if (!config.enabled) return "Paused";
  const { day, weekday, time } = indiaTime(now);
  const hour = Number(time.slice(0, 2));
  const excluded = new Set(config.excluded_dates);

  for (let offset = 0; offset <= 14; offset++) {
    const candidateDay = offsetDay(day, offset);
    const wd = (weekday + offset) % 7;
    if (config.weekdays_only && (wd === 0 || wd === 6)) continue;
    if (excluded.has(candidateDay)) continue;
    const candidateHour = offset === 0 ? Math.max(config.start_hour, hour + 1) : config.start_hour;
    if (candidateHour > config.end_hour) continue;
    const dayLabel = offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : candidateDay;
    const displayHour = candidateHour === 0 ? 12 : candidateHour > 12 ? candidateHour - 12 : candidateHour;
    const ampm = candidateHour >= 12 ? "PM" : "AM";
    return `${dayLabel} ${displayHour}:00 ${ampm} IST`;
  }
  return "No upcoming run in next 14 days";
}

export async function hourlyWindowDelta(
  db: Sql,
  windowFrom: string,
  windowTo: string,
  windowLabel: string
): Promise<HourlyDelta> {
  const [newRes, chgRes] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS count
       FROM recruitment_sheet_submissions
       WHERE first_seen_at >= $1::timestamptz AND first_seen_at < $2::timestamptz`,
      [windowFrom, windowTo]
    ),
    db.query(
      `SELECT current_status AS status, COUNT(*)::int AS count
       FROM recruitment_sheet_changes
       WHERE previous_status <> current_status
         AND detected_at >= $1::timestamptz AND detected_at < $2::timestamptz
       GROUP BY current_status
       ORDER BY count DESC, current_status ASC
       LIMIT 5`,
      [windowFrom, windowTo]
    ),
  ]);
  const breakdown = chgRes.rows.map((r) => ({ status: String(r.status), count: Number(r.count ?? 0) }));
  const statusChanges = breakdown.reduce((sum, item) => sum + item.count, 0);
  return {
    newSubmissions: Number(newRes.rows[0]?.count ?? 0),
    statusChanges,
    breakdown,
    windowLabel,
  };
}

export async function atsDailyDelta(db: Sql, day: string): Promise<AtsDailyDelta> {
  let interviewsToday = 0;
  let stageMovesToday = 0;
  try {
    const intRes = await db.query(
      `SELECT COUNT(*)::int AS count FROM applications
       WHERE stage = 'Interview' AND interview_scheduled = TRUE
         AND COALESCE(to_jsonb(applications)->>'interview_substatus','') IN ('','scheduled')
         AND interview_datetime >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
         AND interview_datetime < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`,
      [day]
    );
    interviewsToday = Number(intRes.rows[0]?.count ?? 0);
  } catch {
    // non-fatal
  }
  try {
    const mvRes = await db.query(
      `SELECT COUNT(*)::int AS count FROM application_stage_history
       WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
         AND created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`,
      [day]
    );
    stageMovesToday = Number(mvRes.rows[0]?.count ?? 0);
  } catch {
    // non-fatal
  }
  return { interviewsToday, stageMovesToday };
}

export function formatHourlyGroupText(input: {
  result: Report;
  audience: "management" | "recruiting" | "hourly";
  slot: HourlySlot;
  allMembersWorkspaceWide: boolean;
  delta?: HourlyDelta | null;
  atsDelta?: AtsDailyDelta | null;
}): string {
  const { result, audience, slot, allMembersWorkspaceWide, delta, atsDelta } = input;
  const lines = [`Aasthix AI · ${slot.label} · ${result.bounds.from} (IST)`];
  if (!result.totals || result.stale) {
    lines.push("Recruitment data is unavailable or stale. Check the last successful Sheet sync in Recruitment Intelligence.");
    return lines.join("\n");
  }

  const lastSync = `Sheet last synced: ${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(result.lastSuccessAt!))} IST`;

  // Scoped recruiting/hourly groups never receive workspace-wide client/recruiter breakdowns.
  if (audience !== "management" && !allMembersWorkspaceWide) {
    if (delta) {
      const total = delta.newSubmissions + delta.statusChanges;
      lines.push(
        total > 0
          ? `${total} new Sheet update${total === 1 ? "" : "s"} in the last hour — open Recruitment Intelligence for your assigned follow-ups.`
          : "No new Sheet updates in the last hour. Open Recruitment Intelligence for your assigned follow-ups."
      );
    } else {
      lines.push("Open your authorized report for current assignments, next follow-up dates and blockers.");
    }
    lines.push(lastSync);
    return lines.join("\n");
  }

  const { submissions, candidates, pending, overdue, available } = result.totals;
  if (slot.kind === "morning") {
    lines.push(`Pending feedback: ${pending} · Over ${result.overdueHours} hours: ${overdue} · Available ≤15d: ${available ?? "unavailable"}`);
    if (result.recruiters.length) {
      lines.push(`Recruiters (today): ${result.recruiters.slice(0, 5).map((r) => `${r.label.replace(/[\r\n@]/g, " ").slice(0, 70)} ${r.count}`).join(", ")}`);
    }
    if (result.clients.length) {
      lines.push(`Clients (today): ${result.clients.slice(0, 5).map((c) => `${c.label.replace(/[\r\n@]/g, " ").slice(0, 70)} ${c.count}`).join(", ")}`);
    }
  } else if (slot.kind === "hourly" && delta) {
    const breakdownText = delta.breakdown.length
      ? ` (${delta.breakdown.map((b) => `${readable(b.status)} ${b.count}`).join(", ")})`
      : "";
    lines.push(`Last hour: ${delta.newSubmissions} new submission${delta.newSubmissions === 1 ? "" : "s"} · ${delta.statusChanges} status change${delta.statusChanges === 1 ? "" : "s"}${breakdownText}`);
    lines.push(`Today so far: ${submissions} submissions · Pending feedback: ${pending} (Over ${result.overdueHours}h: ${overdue})`);
    if (result.recruiters.length) {
      lines.push(`Recruiters (today): ${result.recruiters.slice(0, 5).map((r) => `${r.label.replace(/[\r\n@]/g, " ").slice(0, 70)} ${r.count}`).join(", ")}`);
    }
    if (result.clients.length) {
      lines.push(`Clients (today): ${result.clients.slice(0, 5).map((c) => `${c.label.replace(/[\r\n@]/g, " ").slice(0, 70)} ${c.count}`).join(", ")}`);
    }
  } else {
    // eod
    lines.push(`Today: ${submissions} submissions · Unique candidates: ${candidates ?? "unavailable"} · Status changes: ${result.statusTransitions ?? 0}`);
    lines.push(`Pending feedback: ${pending} · Over ${result.overdueHours} hours: ${overdue} · Data issues: ${result.issueCount ?? 0}`);
    if (result.recruiters.length) {
      lines.push(`Recruiters: ${result.recruiters.slice(0, 5).map((r) => `${r.label.replace(/[\r\n@]/g, " ").slice(0, 70)} ${r.count}`).join(", ")}`);
    }
    if (result.clients.length) {
      lines.push(`Clients: ${result.clients.slice(0, 5).map((c) => `${c.label.replace(/[\r\n@]/g, " ").slice(0, 70)} ${c.count}`).join(", ")}`);
    }
  }

  if (atsDelta) {
    lines.push(`ATS today: ${atsDelta.interviewsToday} interview${atsDelta.interviewsToday === 1 ? "" : "s"} scheduled · ${atsDelta.stageMovesToday} stage move${atsDelta.stageMovesToday === 1 ? "" : "s"}`);
  }
  lines.push(lastSync);
  return lines.join("\n");
}
