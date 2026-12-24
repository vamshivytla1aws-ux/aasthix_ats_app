import { ATS_TIMEZONE } from "@/lib/timezones";

export const STAGES = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] as const;
export const KANBAN_ORDER: readonly Stage[] = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"];
export type Stage = (typeof STAGES)[number];
export type PipelineSort = "recent" | "stale" | "upcoming_interview" | "name";
export type PipelineView = "kanban" | "table";

export const stagePillStyles: Record<Stage, string> = {
  Applied: "border-slate-200 bg-slate-100 text-slate-700",
  Screening: "border-amber-200 bg-amber-50 text-amber-800",
  "Screening Failed": "border-orange-200 bg-orange-50 text-orange-800",
  Interview: "border-sky-200 bg-sky-50 text-sky-800",
  Selected: "border-emerald-200 bg-emerald-50 text-emerald-800",
  Rejected: "border-rose-200 bg-rose-50 text-rose-800",
};

export function sortApplications(rows: ApplicationRow[], sort: PipelineSort): ApplicationRow[] {
  const copy = [...rows];
  copy.sort((a, b) => {
    if (sort === "name") {
      return (a.candidate_full_name || "").localeCompare(b.candidate_full_name || "") || a.id - b.id;
    }
    if (sort === "stale") {
      const ta = new Date(a.updated_at || 0).getTime() || 0;
      const tb = new Date(b.updated_at || 0).getTime() || 0;
      return ta - tb || a.id - b.id;
    }
    if (sort === "upcoming_interview") {
      const now = Date.now();
      const rank = (row: ApplicationRow) => {
        if (!row.interview_datetime) return 2;
        const t = new Date(row.interview_datetime).getTime();
        if (!Number.isFinite(t)) return 2;
        return t >= now ? 0 : 1;
      };
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (ra !== 2) {
        const ta = new Date(a.interview_datetime!).getTime();
        const tb = new Date(b.interview_datetime!).getTime();
        if (ta !== tb) return ta - tb;
      }
    }
    const ta = new Date(a.updated_at || 0).getTime() || 0;
    const tb = new Date(b.updated_at || 0).getTime() || 0;
    return tb - ta || b.id - a.id;
  });
  return copy;
}
export type InterviewActionState = "idle" | "saving" | "creating_google_event" | "sent" | "failed";
export type InterviewFlow = "no_slot" | "upcoming" | "awaiting";

export type InterviewRoundHistoryEntry = {
  previous_round_order?: number | null;
  new_round_order?: number | null;
  previous_round_label?: string | null;
  new_round_label?: string | null;
  event_type?: string | null;
  audience?: string | null;
  created_at?: string | null;
};

export type ApplicationRow = {
  id: number;
  candidate_id: number;
  job_id: number;
  stage: Stage;
  updated_at: string;
  interview_scheduled?: boolean | null;
  interview_datetime?: string | null;
  interview_substatus?: "scheduled" | "completed_followup" | "no_show" | "cancelled" | null;
  interview_completed_at?: string | null;
  interview_status_note?: string | null;
  interview_attendee_emails?: string[] | null;
  calendar_provider?: string | null;
  external_calendar_event_id?: string | null;
  meet_link?: string | null;
  calendar_organizer_email?: string | null;
  calendar_last_synced_at?: string | null;
  calendar_sync_status?: "meet_created" | "invite_sent" | "calendar_sync_failed" | "google_not_connected" | "calendar_event_cancelled" | null;
  calendar_sync_error?: string | null;
  candidate_full_name: string;
  candidate_email?: string | null;
  candidate_phone?: string | null;
  job_title: string;
  reminder_sent?: boolean | null;
  job_company?: string | null;
  job_location?: string | null;
  /** Server-derived edit permission matching applicationAccessPredicate. */
  can_edit?: boolean;
  /** Accountable recruiter (owner) on the card */
  assigned_recruiter_user_id?: number | null;
  assigned_recruiter_name?: string | null;
  current_interview_round_order?: number | null;
  current_interview_round_label?: string | null;
  interview_round_total?: number | null;
  interview_round_status?: string | null;
  rejected_in_round_order?: number | null;
  selected_after_rounds?: number | null;
  interview_round_history?: InterviewRoundHistoryEntry[] | null;
  onboarding_status?: "not_sent" | "sent" | "in_progress" | "submitted" | "exported" | "revoked" | "expired" | null;
  operation_status?: "success" | "partial" | "blocked";
  partial_error?: boolean;
  user_message?: string;
};

export type ChecklistItem = {
  question_id: number;
  category: "technical" | "scenario" | "behavioral" | "hr";
  question: string;
  sort_order?: number;
  asked?: boolean;
  notes?: string | null;
  rating?: number | null;
};

export type ScreeningTestSummary = {
  id: number;
  status: "pending" | "submitted" | "expired";
  expires_at: string;
  submitted_at: string | null;
  score: number | null;
  quality_flag: "high-quality" | "average" | "weak" | null;
};

export type CalendarConnectionStatus = {
  shared_google?: { connected: boolean; configured: boolean; account_email: string | null };
  transactional_email?: { configured: boolean; provider_order?: string[] };
} | null;

export const STAGE_HINTS: Record<Stage, string> = {
  Applied: "New applications land here",
  Screening: "Initial qualification",
  Interview: "Active interview loop",
  Selected: "Offer / hire track",
  Rejected: "Closed for this role",
  "Screening Failed": "Needs recruiter review",
};

export const STAGE_EMPTY_COPY: Record<Stage, { title: string; hint: string }> = {
  Applied: {
    title: "No candidates yet",
    hint: "Add someone with “Add candidate” above, or drag applications here from another column.",
  },
  Screening: {
    title: "Screening is clear",
    hint: "Move candidates from Applied, or pull in matches from the job page.",
  },
  "Screening Failed": {
    title: "No one here",
    hint: "Profiles that fail automated screening land here for recruiter review.",
  },
  Interview: {
    title: "Interview column empty",
    hint: "Schedule from the row menu or drag a candidate into Interview when they are ready.",
  },
  Selected: {
    title: "No offers yet",
    hint: "Confirmed hires and offer-stage candidates appear here.",
  },
  Rejected: {
    title: "No closed-out rows",
    hint: "Rejections with disposition reasons show here for reporting.",
  },
};

export const PIPELINE_WIP_DEFAULTS: Partial<Record<Stage, number>> = {
  Applied: 20,
  Screening: 12,
  Interview: 8,
  "Screening Failed": 10,
};

export const stageStyles: Record<Stage, { headerBg: string; badgeBg: string; badgeText: string }> = {
  Applied: { headerBg: "bg-slate-100", badgeBg: "bg-slate-200/70", badgeText: "text-slate-900" },
  Screening: { headerBg: "bg-amber-100", badgeBg: "bg-amber-200/70", badgeText: "text-amber-900" },
  Interview: { headerBg: "bg-blue-100", badgeBg: "bg-blue-200/70", badgeText: "text-blue-900" },
  Selected: { headerBg: "bg-emerald-100", badgeBg: "bg-emerald-200/70", badgeText: "text-emerald-900" },
  Rejected: { headerBg: "bg-rose-100", badgeBg: "bg-rose-200/70", badgeText: "text-rose-900" },
  "Screening Failed": { headerBg: "bg-orange-100", badgeBg: "bg-orange-200/70", badgeText: "text-orange-900" },
};

export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

export function nextStages(stage: Stage): Stage[] {
  return STAGES.filter((s) => s !== stage);
}

export function canEditCard(app: ApplicationRow, canManage: boolean): boolean {
  return canManage && app.can_edit !== false;
}

export function formatCardDateTime(iso?: string | null): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: ATS_TIMEZONE,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return null;
  }
}

export function appendMeetingDetailsToBody(
  body: string,
  opts: { meetLink?: string | null; meetingMode?: string; meetingLocation?: string }
): string {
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

export function interviewWorkflow(a: ApplicationRow): InterviewFlow {
  if (!a.interview_datetime) return "no_slot";
  const t = new Date(a.interview_datetime).getTime();
  if (!Number.isFinite(t)) return "no_slot";
  return t > Date.now() ? "upcoming" : "awaiting";
}

export function getLocalDateInputs(iso?: string | null): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: "", time: "" };
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ATS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const map = new Map(parts.map((part) => [part.type, part.value]));
  return {
    date: `${map.get("year")}-${map.get("month")}-${map.get("day")}`,
    time: `${map.get("hour")}:${map.get("minute")}`,
  };
}

export function daysSince(iso: string | null | undefined): number {
  if (!iso) return Infinity;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return Infinity;
  return (Date.now() - t) / 86400000;
}

export function getStalenessBadge(
  a: ApplicationRow,
  staleDaysThreshold = 7
): { label: string; tone: "amber" | "rose" } | null {
  if (a.stage === "Selected" || a.stage === "Rejected") return null;
  const idle = daysSince(a.updated_at);
  if (!Number.isFinite(idle)) return null;
  const wholeDays = Math.max(1, Math.floor(idle));
  if (a.stage === "Interview" && !a.interview_datetime && idle > 1) {
    return { label: `No slot · ${wholeDays}d`, tone: idle > staleDaysThreshold ? "rose" : "amber" };
  }
  if (idle > staleDaysThreshold) {
    return { label: `Idle ${wholeDays}d`, tone: idle > staleDaysThreshold * 2 ? "rose" : "amber" };
  }
  return null;
}
