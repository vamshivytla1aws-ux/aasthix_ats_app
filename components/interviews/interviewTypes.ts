import { ATS_TIMEZONE } from "@/lib/timezones";

export type InterviewActionState = "idle" | "saving" | "creating_google_event" | "sent" | "failed";

export type JobOption = { id: number; title: string; company?: string | null };

export type ApplicationRow = {
  id: number;
  stage: "Interview" | "Selected" | "Rejected";
  candidate_id?: number;
  job_id?: number;
  candidate_full_name: string;
  job_title: string;
  job_company?: string | null;
  assigned_recruiter_user_id?: number | null;
  can_edit?: boolean | null;
  interview_scheduled?: boolean | null;
  interview_datetime?: string | null;
  interview_reschedule_reason?: string | null;
  interview_cancel_reason?: string | null;
  interview_no_show?: boolean | null;
  interview_substatus?: "scheduled" | "completed_followup" | "no_show" | "cancelled" | null;
  interview_status_note?: string | null;
  rejected_in_round_order?: number | null;
  selected_after_rounds?: number | null;
  interview_attendee_emails?: string[] | null;
  calendar_provider?: string | null;
  external_calendar_event_id?: string | null;
  meet_link?: string | null;
  calendar_organizer_email?: string | null;
  calendar_last_synced_at?: string | null;
  calendar_sync_status?:
    | "meet_created"
    | "invite_sent"
    | "calendar_sync_failed"
    | "google_not_connected"
    | "calendar_event_cancelled"
    | null;
  calendar_sync_error?: string | null;
  interview_duration_minutes?: number | null;
};

export type InterviewAlert = {
  id: number;
  type: "ongoing" | "upcoming";
  candidate_full_name: string;
  job_title: string;
  interview_datetime: string | null;
  message: string;
};

export type CandidatePacketResponse = {
  candidate?: {
    email?: string | null;
    phone?: string | null;
    location?: string | null;
    resume_url?: string | null;
    skills?: string | null;
  };
  notes?: Array<{ id: number; note: string }>;
};

export type ChecklistResponse = {
  checklist?: Array<{ question_id: number; question: string; asked: boolean; notes?: string | null }>;
};

export type CalendarStatusResponse = {
  shared_google?: {
    connected: boolean;
    configured: boolean;
    account_email: string | null;
    calendar_id: string | null;
    updated_at?: string | null;
    sync_error?: string | null;
  };
};

export function formatDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  try {
    return new Intl.DateTimeFormat("en-IN", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: ATS_TIMEZONE,
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export function formatTime(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  try {
    return new Intl.DateTimeFormat("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: ATS_TIMEZONE,
    }).format(d);
  } catch {
    return d.toLocaleTimeString();
  }
}

export function getLocalDateTimeInputs(iso?: string | null) {
  const base = iso ? new Date(iso) : new Date(Math.ceil(Date.now() / 1_800_000) * 1_800_000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ATS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(base);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

export function appendMeetingDetailsToBody(
  body: string,
  opts: { meetLink?: string | null; meetingMode?: string; meetingLocation?: string },
) {
  const next = String(body || "").trim();
  const details: string[] = [];
  if (opts.meetLink && !next.includes(opts.meetLink)) {
    details.push(`Join link: ${opts.meetLink}`);
  } else if (!opts.meetLink && opts.meetingLocation?.trim()) {
    details.push(`Location / access details: ${opts.meetingLocation.trim()}`);
  }
  if (details.length === 0) return next;
  return `${next}\n\n${details.join("\n")}`.trim();
}

export function getSlaBadge(row: ApplicationRow, nowMs = Date.now(), overdueHoursThreshold = 2) {
  if (
    row.stage !== "Interview" ||
    !row.interview_scheduled ||
    row.interview_no_show ||
    row.interview_substatus === "completed_followup" ||
    row.interview_substatus === "cancelled" ||
    row.interview_substatus === "no_show"
  ) {
    return { label: "Closed", className: "bg-slate-100 text-slate-600 ring-slate-200" };
  }
  const value = row.interview_datetime;
  if (!value) {
    return { label: "No slot", className: "bg-slate-100 text-slate-600 ring-slate-200" };
  }
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) {
    return { label: "Unknown", className: "bg-slate-100 text-slate-600 ring-slate-200" };
  }
  const diffMins = Math.floor((t - nowMs) / 60_000);
  if (diffMins < 0) {
    const overdueMins = Math.abs(diffMins);
    const isCritical = overdueMins >= overdueHoursThreshold * 60;
    const label = overdueMins >= 60 ? `Overdue ${Math.floor(overdueMins / 60)}h ${overdueMins % 60}m` : `Overdue ${overdueMins}m`;
    return {
      label,
      className: isCritical
        ? "bg-rose-50 text-rose-700 ring-rose-200"
        : "bg-amber-50 text-amber-800 ring-amber-200",
    };
  }
  if (diffMins <= 120) {
    return { label: `Due in ${diffMins}m`, className: "bg-amber-50 text-amber-700 ring-amber-200" };
  }
  return { label: "On track", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" };
}

export function getInterviewOutcome(row: ApplicationRow) {
  if (row.stage === "Rejected") {
    return { label: "Rejected", className: "bg-rose-50 text-rose-700 ring-rose-200" };
  }
  if (row.stage === "Selected") {
    return { label: "Selected", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" };
  }
  if (row.interview_substatus === "completed_followup") {
    return { label: "Completed · follow-up", className: "bg-teal-50 text-[#0f766e] ring-teal-200" };
  }
  if (row.interview_substatus === "no_show" || row.interview_no_show) {
    return { label: "No show", className: "bg-amber-50 text-amber-700 ring-amber-200" };
  }
  if (row.interview_substatus === "cancelled") {
    return { label: "Cancelled", className: "bg-slate-100 text-slate-700 ring-slate-200" };
  }
  if (row.interview_scheduled && row.interview_datetime) {
    return { label: "Scheduled", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" };
  }
  return { label: "Follow-up pending", className: "bg-slate-100 text-slate-700 ring-slate-200" };
}

export function getCalendarSyncBadge(row: ApplicationRow) {
  switch (row.calendar_sync_status) {
    case "meet_created":
    case "invite_sent":
      return { label: "Synced", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" };
    case "calendar_sync_failed":
      return { label: "Sync failed", className: "bg-rose-50 text-rose-700 ring-rose-200" };
    case "google_not_connected":
      return { label: "Not connected", className: "bg-amber-50 text-amber-800 ring-amber-200" };
    case "calendar_event_cancelled":
      return { label: "Event cancelled", className: "bg-slate-100 text-slate-600 ring-slate-200" };
    default:
      return { label: "Not synced", className: "bg-slate-100 text-slate-500 ring-slate-200" };
  }
}
