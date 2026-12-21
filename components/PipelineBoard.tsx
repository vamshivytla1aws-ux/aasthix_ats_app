"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { DragDropContext, Droppable, Draggable, type DropResult } from "@hello-pangea/dnd";
import Link from "next/link";
import { Calendar, ClipboardList, Mail } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import type { Density } from "@/lib/useDensity";
import RowActionsMenu, { type RowActionItem } from "@/components/enterprise/RowActionsMenu";
import Toast from "@/components/Toast";
import DispositionReasonModal from "@/components/DispositionReasonModal";
import ApplicationEmailModal from "@/components/pipeline/ApplicationEmailModal";
import PipelineApplicationDrawer from "@/components/pipeline/PipelineApplicationDrawer";
import OnboardingLinkModal from "@/components/pipeline/OnboardingLinkModal";
import { INTELLIGENCE_V3_ENABLED } from "@/lib/featureFlags";
import { ATS_TIMEZONE, ATS_TIMEZONE_LABEL, kolkataLocalToUtcIso } from "@/lib/timezones";
import { DatePicker, TimePicker } from "@/components/ui/DateTimeFields";
import { toToastTone, toastMsForTone } from "@/lib/operationFeedback";
import ViewportPortal from "@/components/ui/ViewportPortal";
import SearchableSelect from "@/components/ui/SearchableSelect";

const STAGES = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"] as const;
type Stage = (typeof STAGES)[number];
type InterviewActionState = "idle" | "saving" | "creating_google_event" | "sent" | "failed";

type ApplicationRow = {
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
  job_title: string;
  reminder_sent?: boolean | null;
  job_company?: string | null;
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
};

type InterviewRoundHistoryEntry = {
  previous_round_order?: number | null;
  new_round_order?: number | null;
  previous_round_label?: string | null;
  new_round_label?: string | null;
  event_type?: string | null;
  audience?: string | null;
  created_at?: string | null;
};
type ChecklistItem = {
  question_id: number;
  category: "technical" | "scenario" | "behavioral" | "hr";
  question: string;
  sort_order?: number;
  asked?: boolean;
  notes?: string | null;
  rating?: number | null;
};

type ScreeningTestSummary = {
  id: number;
  status: "pending" | "submitted" | "expired";
  expires_at: string;
  submitted_at: string | null;
  score: number | null;
  quality_flag: "high-quality" | "average" | "weak" | null;
};

function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

function nextStages(stage: Stage) {
  return STAGES.filter((s) => s !== stage);
}

/** Column subtitles — same pattern as the product roadmap board */
const STAGE_HINTS: Record<Stage, string> = {
  Applied: "New applications land here",
  Screening: "Initial qualification",
  Interview: "Active interview loop",
  Selected: "Offer / hire track",
  Rejected: "Closed for this role",
  "Screening Failed": "Needs recruiter review",
};

const STAGE_EMPTY_COPY: Record<Stage, { title: string; hint: string }> = {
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

function formatCardDateTime(iso?: string | null) {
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

function parseEmailListInput(raw: string) {
  return Array.from(
    new Set(
      String(raw || "")
        .split(/[,;\n]+/)
        .map((part) => part.trim())
        .filter(Boolean)
    )
  );
}

function appendMeetingDetailsToBody(body: string, opts: { meetLink?: string | null; meetingMode?: string; meetingLocation?: string }) {
  let next = String(body || "").trim();
  const details: string[] = [];
  if (opts.meetLink && !next.includes(opts.meetLink)) {
    details.push(`Join link: ${opts.meetLink}`);
  } else if (!opts.meetLink && opts.meetingLocation?.trim()) {
    details.push(`Location / access details: ${opts.meetingLocation.trim()}`);
  }
  if (details.length === 0) return next;
  return `${next}\n\n${details.join("\n")}`.trim();
}

type InterviewFlow = "no_slot" | "upcoming" | "awaiting";

function interviewWorkflow(a: ApplicationRow): InterviewFlow {
  if (!a.interview_datetime) return "no_slot";
  const t = new Date(a.interview_datetime).getTime();
  if (!Number.isFinite(t)) return "no_slot";
  return t > Date.now() ? "upcoming" : "awaiting";
}

function InterviewSubstateBadge({
  flow,
  substatus,
}: {
  flow: InterviewFlow;
  substatus?: ApplicationRow["interview_substatus"];
}) {
  const substatusMap: Record<NonNullable<ApplicationRow["interview_substatus"]>, { label: string; className: string }> = {
    scheduled: {
      label: "Scheduled",
      className:
        "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-100",
    },
    completed_followup: {
      label: "Completed · follow-up",
      className:
        "border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-800 dark:bg-violet-950/60 dark:text-violet-100",
    },
    no_show: {
      label: "No show",
      className:
        "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-100",
    },
    cancelled: {
      label: "Cancelled",
      className:
        "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-800/80 dark:text-slate-200",
    },
  };
  const map: Record<InterviewFlow, { label: string; className: string }> = {
    no_slot: {
      label: "No slot",
      className:
        "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-800/80 dark:text-slate-200",
    },
    upcoming: {
      label: "Upcoming",
      className:
        "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-100",
    },
    awaiting: {
      label: "Awaiting decision",
      className:
        "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-100",
    },
  };
  const x = substatus ? substatusMap[substatus] : map[flow];
  return (
    <span
      className={[
        "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none",
        x.className,
      ].join(" ")}
    >
      {x.label}
    </span>
  );
}

function RoundIndexStepper({ currentOrder, total }: { currentOrder: number; total: number }) {
  const t = Math.max(1, Math.min(total || 1, 8));
  const o = Math.min(Math.max(currentOrder || 1, 1), t);
  return (
    <div
      className="inline-flex items-center gap-0.5 rounded-md border border-indigo-200/80 bg-indigo-50/80 px-1.5 py-0.5 dark:border-indigo-900/50 dark:bg-indigo-950/40"
      title={`Round ${o} of ${total}`}
    >
      <span className="text-[10px] font-bold tabular-nums text-indigo-900 dark:text-indigo-100">
        {o}/{total}
      </span>
      <div className="flex items-center gap-px pl-0.5" aria-hidden>
        {Array.from({ length: t }, (_, i) => {
          const step = i + 1;
          const active = step === o;
          const done = step < o;
          return (
            <span
              key={step}
              className={[
                "rounded-full",
                active
                  ? "h-2 w-2 bg-indigo-600 ring-1 ring-indigo-400/50 dark:bg-indigo-400"
                  : done
                    ? "h-1.5 w-1.5 bg-indigo-300 dark:bg-indigo-700"
                    : "h-1.5 w-1.5 bg-slate-200 dark:bg-slate-600",
              ].join(" ")}
            />
          );
        })}
      </div>
    </div>
  );
}

const PIPELINE_WIP_DEFAULTS: Partial<Record<Stage, number>> = {
  Applied: 20,
  Screening: 12,
  Interview: 8,
  "Screening Failed": 10,
};

const stageStyles: Record<Stage, { headerBg: string; badgeBg: string; badgeText: string }> = {
  Applied: {
    headerBg: "bg-slate-100",
    badgeBg: "bg-slate-200/70",
    badgeText: "text-slate-900",
  },
  Screening: {
    headerBg: "bg-amber-100",
    badgeBg: "bg-amber-200/70",
    badgeText: "text-amber-900",
  },
  Interview: {
    headerBg: "bg-blue-100",
    badgeBg: "bg-blue-200/70",
    badgeText: "text-blue-900",
  },
  Selected: {
    headerBg: "bg-emerald-100",
    badgeBg: "bg-emerald-200/70",
    badgeText: "text-emerald-900",
  },
  Rejected: {
    headerBg: "bg-rose-100",
    badgeBg: "bg-rose-200/70",
    badgeText: "text-rose-900",
  },
  "Screening Failed": {
    headerBg: "bg-orange-100",
    badgeBg: "bg-orange-200/70",
    badgeText: "text-orange-900",
  },
};

export default function PipelineBoard({
  applications,
  onStageUpdated,
  onRefreshRequested,
  onApplicationRemoved,
  canManage = true,
  density = "compact",
  recruiters = [],
  currentUserId,
  bulkSelectMode = false,
  selectedApplicationIds,
  onToggleApplicationSelected,
  wipLimitsOverride,
  staleDaysThreshold = 7,
  isRefreshing = false,
}: {
  applications: ApplicationRow[];
  onStageUpdated: (updated: ApplicationRow) => void;
  onRefreshRequested?: () => void;
  /** After DELETE /api/applications/:id */
  onApplicationRemoved?: (applicationId: number) => void;
  canManage?: boolean;
  density?: Density;
  recruiters?: { id: number; full_name: string }[];
  currentUserId?: number;
  /** When true, drag is disabled and cards show selection checkboxes */
  bulkSelectMode?: boolean;
  selectedApplicationIds?: Set<number>;
  onToggleApplicationSelected?: (applicationId: number) => void;
  /** Merges over built-in defaults; usually from `jobs.pipeline_wip_limits` when a job filter is active. */
  wipLimitsOverride?: Partial<Record<Stage, number>>;
  /** Highlight Interview cards when `updated_at` is older than this many days (or interview not scheduled). */
  staleDaysThreshold?: number;
  /** SWR revalidation — soft pulse on the board without removing cards. */
  isRefreshing?: boolean;
}) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [localApplications, setLocalApplications] = useState<ApplicationRow[]>(applications);
  const dragInFlightRef = useRef(false);
  const lastOptimisticMoveAtRef = useRef(0);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleApp, setScheduleApp] = useState<ApplicationRow | null>(null);
  const [scheduleDate, setScheduleDate] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const [scheduleDurationMinutes, setScheduleDurationMinutes] = useState<15 | 30 | 45 | 60>(60);

  const [confirmScheduleOpen, setConfirmScheduleOpen] = useState(false);
  const [confirmScheduleIso, setConfirmScheduleIso] = useState<string>("");
  const [scheduleSendEmail, setScheduleSendEmail] = useState(false);
  const [scheduleDeliveryRetry, setScheduleDeliveryRetry] = useState(false);
  const [scheduleDialogError, setScheduleDialogError] = useState<string | null>(null);
  const [scheduleActionState, setScheduleActionState] = useState<InterviewActionState>("idle");
  const [scheduleAttendees, setScheduleAttendees] = useState("");
  const [scheduleTimezone, setScheduleTimezone] = useState(
    ATS_TIMEZONE_LABEL
  );
  const [scheduleMeetingMode, setScheduleMeetingMode] = useState("Google Meet");
  const [scheduleMeetingLocation, setScheduleMeetingLocation] = useState("");
  const [scheduleNotes, setScheduleNotes] = useState("");
  const [scheduleDraftTo, setScheduleDraftTo] = useState("");
  const [scheduleDraftCc, setScheduleDraftCc] = useState("");
  const [scheduleDraftSubject, setScheduleDraftSubject] = useState("");
  const [scheduleDraftBody, setScheduleDraftBody] = useState("");
  const [scheduleDraftBusy, setScheduleDraftBusy] = useState(false);
  const [scheduleDraftError, setScheduleDraftError] = useState<string | null>(null);
  const [scheduleDraftSource, setScheduleDraftSource] = useState<"ai" | "fallback" | null>(null);
  const scheduleDraftKeyRef = useRef<string>("");
  const scheduleDraftEditedRef = useRef(false);
  const scheduleInviteIdempotencyRef = useRef<string>("");

  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [rescheduleApp, setRescheduleApp] = useState<ApplicationRow | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduleTime, setRescheduleTime] = useState("");
  const [rescheduleDurationMinutes, setRescheduleDurationMinutes] = useState<15 | 30 | 45 | 60>(60);
  const [rescheduleSendEmail, setRescheduleSendEmail] = useState(false);
  const [rescheduleDeliveryRetry, setRescheduleDeliveryRetry] = useState(false);
  const [rescheduleDialogError, setRescheduleDialogError] = useState<string | null>(null);
  const [rescheduleActionState, setRescheduleActionState] = useState<InterviewActionState>("idle");
  const [rescheduleAttendees, setRescheduleAttendees] = useState("");
  const [rescheduleTimezone, setRescheduleTimezone] = useState(
    ATS_TIMEZONE_LABEL
  );
  const [rescheduleMeetingMode, setRescheduleMeetingMode] = useState("Google Meet");
  const [rescheduleMeetingLocation, setRescheduleMeetingLocation] = useState("");
  const [rescheduleNotes, setRescheduleNotes] = useState("");
  const [rescheduleDraftTo, setRescheduleDraftTo] = useState("");
  const [rescheduleDraftCc, setRescheduleDraftCc] = useState("");
  const [rescheduleDraftSubject, setRescheduleDraftSubject] = useState("");
  const [rescheduleDraftBody, setRescheduleDraftBody] = useState("");
  const [rescheduleDraftBusy, setRescheduleDraftBusy] = useState(false);
  const [rescheduleDraftError, setRescheduleDraftError] = useState<string | null>(null);
  const [rescheduleDraftSource, setRescheduleDraftSource] = useState<"ai" | "fallback" | null>(null);
  const rescheduleDraftKeyRef = useRef<string>("");
  const rescheduleDraftEditedRef = useRef(false);
  const rescheduleInviteIdempotencyRef = useRef<string>("");
  const [calendarStatus, setCalendarStatus] = useState<{
    shared_google?: { connected: boolean; configured: boolean; account_email: string | null };
    transactional_email?: { configured: boolean; provider_order?: string[] };
  } | null>(null);
  const [decisionOpen, setDecisionOpen] = useState(false);
  const [decisionApp, setDecisionApp] = useState<ApplicationRow | null>(null);
  const [checklistLoading, setChecklistLoading] = useState(false);
  const [checklistSaving, setChecklistSaving] = useState(false);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [screeningByApplication, setScreeningByApplication] = useState<Record<number, ScreeningTestSummary | null>>({});
  const [toast, setToast] = useState<{ message: string; variant: "success" | "partial" | "blocked" | "error" | "info"; detail?: string; autoHideMs?: number } | null>(null);
  const [changeRecruiterApp, setChangeRecruiterApp] = useState<ApplicationRow | null>(null);
  const [changeRecruiterUserId, setChangeRecruiterUserId] = useState<string>("");
  const [removeConfirmApp, setRemoveConfirmApp] = useState<ApplicationRow | null>(null);
  const [pendingReject, setPendingReject] = useState<
    | { kind: "interview"; app: ApplicationRow; sendEmail?: boolean }
    | { kind: "stage"; app: ApplicationRow }
    | { kind: "drag"; app: ApplicationRow }
    | null
  >(null);
  const [emailModalApp, setEmailModalApp] = useState<ApplicationRow | null>(null);
  const [decisionAudience, setDecisionAudience] = useState<"client" | "internal">("client");
  const [decisionSendEmail, setDecisionSendEmail] = useState(false);
  const [undoStage, setUndoStage] = useState<{ applicationId: number; stage: Stage } | null>(null);
  const [drawerApp, setDrawerApp] = useState<ApplicationRow | null>(null);
  const [onboardingApp, setOnboardingApp] = useState<ApplicationRow | null>(null);
  const [riskByApplicationId, setRiskByApplicationId] = useState<Record<number, number>>({});

  /** True from drag start until drag end — blocks prop sync that would break @hello-pangea/dnd mid-drag */
  const dragSessionRef = useRef(false);

  function notifyForbidden(err: unknown) {
    if (err instanceof ApiError && err.status === 403) {
      setToast({
        message: `${String(err.message)} — enable pipeline.manage (or admin) to update stages and interviews.`,
        variant: "blocked",
        autoHideMs: toastMsForTone("blocked"),
      });
      return true;
    }
    return false;
  }

  useEffect(() => {
    if (!error) return;
    setToast({ message: error, variant: toToastTone("error"), autoHideMs: toastMsForTone("error") });
    setError(null);
  }, [error]);

  useEffect(() => {
    if (!success) return;
    if (undoStage) return;
    setToast({ message: success, variant: toToastTone("success"), autoHideMs: 1000 });
    setSuccess(null);
  }, [success, undoStage]);

  const dndDisabled =
    !canManage ||
    busyId !== null ||
    scheduleOpen ||
    confirmScheduleOpen ||
    rescheduleOpen ||
    decisionOpen ||
    emailModalApp !== null ||
    drawerApp !== null ||
    bulkSelectMode;
  const boardMinWidth = density === "comfortable" ? "min-w-[1200px]" : density === "compact" ? "min-w-[1100px]" : "min-w-[980px]";
  const columnPad = density === "comfortable" ? "p-4" : density === "compact" ? "p-3" : "p-2.5";
  const cardPad = density === "comfortable" ? "p-3.5" : density === "compact" ? "p-3" : "p-2.5";
  const columnGap = density === "comfortable" ? "gap-4" : density === "compact" ? "gap-3" : "gap-2.5";
  const cardGap = density === "comfortable" ? "space-y-3" : density === "compact" ? "space-y-2.5" : "space-y-2";
  const cardTitleClass = density === "ultra" ? "text-xs font-semibold text-slate-900 truncate" : "text-sm font-semibold text-slate-900 truncate";
  const cardSubClass = density === "ultra" ? "text-[11px] text-slate-600 truncate" : "text-xs text-slate-600 truncate";
  const wipEffective = useMemo(() => ({ ...PIPELINE_WIP_DEFAULTS, ...(wipLimitsOverride ?? {}) }), [wipLimitsOverride]);

  function daysSince(iso: string | null | undefined) {
    if (!iso) return Infinity;
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return Infinity;
    return (Date.now() - t) / 86400000;
  }

  function isStaleCard(a: ApplicationRow) {
    const idle = daysSince(a.updated_at);
    if (a.stage === "Selected" || a.stage === "Rejected") return false;
    if (a.stage === "Interview" && !a.interview_datetime && idle > 1) return true;
    return idle > staleDaysThreshold;
  }

  const grouped = useMemo(() => {
    const map: Record<Stage, ApplicationRow[]> = {
      Applied: [],
      Screening: [],
      Interview: [],
      "Screening Failed": [],
      Selected: [],
      Rejected: [],
    };
    for (const a of localApplications) {
      const stage = isStage(a.stage) ? a.stage : "Applied";
      map[stage].push(a);
    }
    return map;
  }, [localApplications]);

  const reconcileLocalApplication = useCallback((updated: ApplicationRow) => {
    setLocalApplications((prev) => {
      const hasRow = prev.some((row) => row.id === updated.id);
      if (!hasRow) return prev;
      return prev.map((row) =>
        row.id === updated.id ? { ...row, ...updated, stage: updated.stage } : row
      );
    });
  }, []);

  useEffect(() => {
    if (!INTELLIGENCE_V3_ENABLED) return;
    let cancelled = false;
    apiFetchJson<{ rows?: Array<{ entity_id: number; risk_score: number; risk_type: string }> }>(
      "/api/intelligence/application-risk"
    )
      .then((data) => {
        if (cancelled) return;
        const map: Record<number, number> = {};
        for (const row of data.rows || []) {
          const id = Number(row.entity_id);
          const score = Number(row.risk_score || 0);
          if (!Number.isFinite(id) || id <= 0) continue;
          map[id] = Math.max(map[id] ?? 0, score);
        }
        setRiskByApplicationId(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [localApplications.length]);

  const optimisticallyPatchApplication = useCallback((applicationId: number, patch: Partial<ApplicationRow>) => {
    lastOptimisticMoveAtRef.current = Date.now();
    flushSync(() => {
      setLocalApplications((prev) =>
        prev.map((row) =>
          row.id === applicationId
            ? {
                ...row,
                ...patch,
                stage: (patch.stage ?? row.stage) as Stage,
              }
            : row
        )
      );
    });
  }, []);

  // Keep local UI state in sync with parent updates.
  // Preserve very recent optimistic stage changes briefly to avoid snap-back while
  // parent state catches up after PATCH.
  useEffect(() => {
    if (dragSessionRef.current) return;
    if (dragInFlightRef.current) return;
    setLocalApplications((prev) => {
      const now = Date.now();
      const keepLocalStage = now - lastOptimisticMoveAtRef.current < 2000;
      const prevMap = new Map(prev.map((x) => [x.id, x]));
      const merged = applications.map((a) => {
        const local = prevMap.get(a.id);
        if (!local) return a;
        if (keepLocalStage && local.stage !== a.stage) {
          return { ...a, stage: local.stage };
        }
        return { ...local, ...a };
      });
      return merged;
    });
  }, [applications]);

  useEffect(() => {
    let alive = true;
    apiFetchJson<{ shared_google?: { connected: boolean; configured: boolean; account_email: string | null } }>(
      "/api/settings/calendar"
    )
      .then((data) => {
        if (alive) setCalendarStatus(data);
      })
      .catch(() => {
        if (alive) setCalendarStatus(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  const screeningIdsKey = useMemo(
    () =>
      localApplications
        .filter((x) => x.stage === "Screening" || x.stage === "Screening Failed")
        .map((x) => x.id)
        .sort((a, b) => a - b)
        .join(","),
    [localApplications]
  );

  useEffect(() => {
    if (!screeningIdsKey) {
      setScreeningByApplication({});
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetchJson<{ tests?: Record<string, ScreeningTestSummary | null> }>(
          `/api/screening-tests/by-applications?ids=${encodeURIComponent(screeningIdsKey)}`
        );
        if (cancelled) return;
        const next: Record<number, ScreeningTestSummary | null> = {};
        for (const idStr of screeningIdsKey.split(",")) {
          const idNum = Number(idStr);
          if (Number.isFinite(idNum)) next[idNum] = res.tests?.[idStr] || null;
        }
        setScreeningByApplication(next);
      } catch {
        if (!cancelled) setScreeningByApplication({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [screeningIdsKey]);

  async function updateStage(id: number, stage: Stage) {
    if (!canManage) {
      setError("You need pipeline.manage permission to update stages.");
      return;
    }
    setUndoStage(null);
    if (stage === "Rejected") {
      const app = localApplications.find((a) => a.id === id);
      if (app) setPendingReject({ kind: "stage", app });
      return;
    }
    setBusyId(id);
    setError(null);
    const previousApplications = localApplications;
    const optimisticRow = localApplications.find((a) => a.id === id);
    try {
      if (optimisticRow) {
        const optimisticUpdated = { ...optimisticRow, stage, updated_at: new Date().toISOString() };
        optimisticallyPatchApplication(id, optimisticUpdated);
        onStageUpdated(optimisticUpdated);
      }
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, stage }),
      });
      reconcileLocalApplication(updated);
      onStageUpdated(updated);
      onRefreshRequested?.();
    } catch (err: any) {
      flushSync(() => setLocalApplications(previousApplications));
      if (optimisticRow) onStageUpdated(optimisticRow);
      if (!notifyForbidden(err)) {
        const status = typeof err?.status === "number" ? ` (${err.status})` : "";
        setError((err?.message || "Something went wrong") + status);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function revertLastStageMove() {
    if (!undoStage || !canManage) return;
    setBusyId(undoStage.applicationId);
    setError(null);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: undoStage.applicationId,
          stage: undoStage.stage,
          stage_change_reason: "Undo last pipeline drag",
        }),
      });
      onStageUpdated(updated);
      setUndoStage(null);
      setSuccess("Restored previous stage.");
    } catch (err: unknown) {
      if (!notifyForbidden(err)) setError(err instanceof Error ? err.message : "Undo failed");
    } finally {
      setBusyId(null);
    }
  }

  function openScheduleModal(app: ApplicationRow) {
    setError(null);
    setSuccess(null);
    setScheduleApp(app);
    setScheduleDate("");
    setScheduleTime("");
    setConfirmScheduleIso("");
    setConfirmScheduleOpen(false);
    setScheduleSendEmail(false);
    setScheduleDeliveryRetry(false);
    setScheduleDialogError(null);
    setScheduleActionState("idle");
    setScheduleAttendees(Array.isArray(app.interview_attendee_emails) ? app.interview_attendee_emails.join(", ") : "");
    setScheduleTimezone(ATS_TIMEZONE_LABEL);
    setScheduleDurationMinutes(60);
    setScheduleMeetingMode("Google Meet");
    setScheduleMeetingLocation("");
    setScheduleNotes("");
    setScheduleDraftTo("");
    setScheduleDraftCc(Array.isArray(app.interview_attendee_emails) ? app.interview_attendee_emails.join(", ") : "");
    setScheduleDraftSubject("");
    setScheduleDraftBody("");
    setScheduleDraftError(null);
    setScheduleDraftSource(null);
    scheduleDraftKeyRef.current = "";
    scheduleDraftEditedRef.current = false;
    scheduleInviteIdempotencyRef.current = crypto.randomUUID();
    setScheduleOpen(true);
    void loadChecklist(app.id);
  }

  const generateScheduleInviteDraft = useCallback(async (force = false) => {
    if (!scheduleApp || !scheduleDate || !scheduleTime) return;
    const key = JSON.stringify({
      appId: scheduleApp.id,
      scheduleDate,
      scheduleTime,
      scheduleTimezone,
      scheduleDurationMinutes,
      scheduleMeetingMode,
      scheduleMeetingLocation,
      scheduleAttendees,
      scheduleNotes,
    });
    if (!force && scheduleDraftEditedRef.current) return;
    if (!force && scheduleDraftKeyRef.current === key) return;
    scheduleDraftKeyRef.current = key;
    setScheduleDraftBusy(true);
    setScheduleDraftError(null);
    try {
      const iso = kolkataLocalToUtcIso(scheduleDate, scheduleTime);
      if (!iso) {
        setScheduleDraftError("Invalid interview date/time.");
        return;
      }
      const data = await apiFetchJson<{
        subject?: string;
        body?: string;
        defaultTo?: string;
        defaultCc?: string[];
        source?: "ai" | "fallback";
      }>(`/api/applications/${scheduleApp.id}/draft-interview-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          interviewDatetime: iso,
          timezoneLabel: scheduleTimezone,
          durationMinutes: scheduleDurationMinutes,
          meetingMode: scheduleMeetingMode,
          meetingLocation: scheduleMeetingLocation,
          panelEmails: scheduleAttendees,
          notes: scheduleNotes,
          meetLink: scheduleApp.meet_link || null,
          isReschedule: false,
        }),
      });
      if (typeof data.subject === "string") setScheduleDraftSubject(data.subject);
      if (typeof data.body === "string") setScheduleDraftBody(data.body);
      if (typeof data.defaultTo === "string") setScheduleDraftTo(data.defaultTo);
      if (Array.isArray(data.defaultCc)) setScheduleDraftCc(data.defaultCc.join(", "));
      setScheduleDraftSource(data.source ?? null);
      if (!force) scheduleDraftEditedRef.current = false;
    } catch (err: any) {
      setScheduleDraftError(err?.message || "Failed to generate interview invite draft.");
    } finally {
      setScheduleDraftBusy(false);
    }
  }, [
    scheduleApp,
    scheduleDate,
    scheduleTime,
    scheduleTimezone,
    scheduleDurationMinutes,
    scheduleMeetingMode,
    scheduleMeetingLocation,
    scheduleAttendees,
    scheduleNotes,
  ]);

  async function loadChecklist(appId: number) {
    setChecklistLoading(true);
    try {
      const res = await apiFetchJson<{ checklist: ChecklistItem[] }>(`/api/applications/${appId}/interview-checklist`);
      setChecklist(Array.isArray(res?.checklist) ? res.checklist : []);
    } catch {
      setChecklist([]);
    } finally {
      setChecklistLoading(false);
    }
  }

  async function saveChecklist(appId: number) {
    setChecklistSaving(true);
    try {
      await apiFetchJson(`/api/applications/${appId}/interview-checklist`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checklist }),
      });
    } finally {
      setChecklistSaving(false);
    }
  }

  const handleDragStart = useCallback(() => {
    dragSessionRef.current = true;
  }, []);

  function parseApplicationDraggableId(draggableId: string): number | null {
    const m = /^app-(\d+)$/.exec(draggableId);
    if (m) return Number(m[1]);
    const n = Number(draggableId);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * Must stay synchronous for @hello-pangea/dnd: the library does not await onDragEnd.
   * If we `async` + `await` here, React never commits before the drag finishes → card snaps back.
   * We flushSync the list update, then PATCH in the background.
   */
  function handleDragEnd(result: DropResult) {
    try {
      if (result.reason === "CANCEL") return;
      if (!canManage) {
        setError("You need pipeline.manage permission to move cards.");
        return;
      }

      const { destination, source, draggableId } = result;
      if (!destination) return;

      if (destination.droppableId === source.droppableId && destination.index === source.index) return;

      if (dndDisabled) return;

      const dest = destination.droppableId;
      const src = source.droppableId;

      if (!isStage(dest) || !isStage(src)) return;

      const sourceStage = src;
      const destStage = dest;

      const appId = parseApplicationDraggableId(draggableId);
      if (appId === null) return;

      // Same-column reorder (local only — not persisted to API)
      if (sourceStage === destStage) {
        const buckets: Record<Stage, ApplicationRow[]> = {
          Applied: [],
          Screening: [],
          Interview: [],
          "Screening Failed": [],
          Selected: [],
          Rejected: [],
        };
        for (const a of localApplications) {
          const s = isStage(a.stage) ? a.stage : "Applied";
          buckets[s].push(a);
        }
        const list = buckets[sourceStage];
        const fromIndex = list.findIndex((x) => x.id === appId);
        if (fromIndex < 0) return;
        const [moved] = list.splice(fromIndex, 1);
        if (!moved) return;
        list.splice(destination.index, 0, moved);
        const next = STAGES.flatMap((s) => buckets[s]);
        flushSync(() => setLocalApplications(next));
        return;
      }

      const app = localApplications.find((a) => a.id === appId);
      if (!app) return;

      if (app.stage === destStage) return;

      if (dndDisabled) return;

      if (destStage === "Rejected") {
        setPendingReject({ kind: "drag", app });
        return;
      }

      setError(null);
      setSuccess(null);

      const prevLocalApps = localApplications;
      const prevByStage: Record<Stage, ApplicationRow[]> = {
        Applied: [],
        Screening: [],
        Interview: [],
        "Screening Failed": [],
        Selected: [],
        Rejected: [],
      };
      for (const a of localApplications) {
        const s = isStage(a.stage) ? a.stage : "Applied";
        prevByStage[s].push(a);
      }

      const byStageIds: Record<Stage, number[]> = {
        Applied: prevByStage.Applied.map((x) => x.id),
        Screening: prevByStage.Screening.map((x) => x.id),
        Interview: prevByStage.Interview.map((x) => x.id),
        "Screening Failed": prevByStage["Screening Failed"].map((x) => x.id),
        Selected: prevByStage.Selected.map((x) => x.id),
        Rejected: prevByStage.Rejected.map((x) => x.id),
      };

      const fromIndex = byStageIds[sourceStage].findIndex((x) => x === appId);
      if (fromIndex < 0) return;
      byStageIds[sourceStage].splice(fromIndex, 1);
      byStageIds[destStage].splice(destination.index, 0, appId);

      const appMap = new Map(localApplications.map((x) => [x.id, x]));
      const movedApp: ApplicationRow = { ...appMap.get(appId)!, stage: destStage };

      const nextApps: ApplicationRow[] = STAGES.flatMap((s) =>
        byStageIds[s].map((id) => (id === appId ? movedApp : appMap.get(id)!))
      );

      dragInFlightRef.current = true;
      lastOptimisticMoveAtRef.current = Date.now();
      setBusyId(appId);

      flushSync(() => setLocalApplications(nextApps));

      void (async () => {
        try {
          const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: appId, stage: destStage }),
          });

          onStageUpdated(updated);
          onRefreshRequested?.();
          setLocalApplications((prev) =>
            prev.map((row) => (row.id === updated.id ? { ...row, ...updated, stage: destStage } : row))
          );

          setUndoStage({ applicationId: appId, stage: sourceStage });
          setSuccess(`Moved to ${destStage}.`);

          if (destStage === "Interview" && !app.interview_datetime) {
            setBusyId(null);
            openScheduleModal(updated);
          }
        } catch (err: any) {
          flushSync(() => setLocalApplications(prevLocalApps));
          if (!notifyForbidden(err)) {
            const status = typeof err?.status === "number" ? ` (${err.status})` : "";
            setError((err?.message || "Something went wrong") + status);
          }
        } finally {
          setBusyId(null);
          dragInFlightRef.current = false;
        }
      })();
    } finally {
      dragSessionRef.current = false;
    }
  }

  /** Prevent card drag when using action buttons (RBD / hello-pangea pattern) */
  function stopDragMouseDown(e: React.MouseEvent | React.TouchEvent | React.PointerEvent) {
    e.stopPropagation();
  }

  async function submitInterviewSchedule(sendInvite = false) {
    if (!scheduleApp) return;
    if (!scheduleDate || !scheduleTime) {
      setScheduleDialogError("Select a valid interview date and time before continuing.");
      return;
    }
    if (sendInvite && (!scheduleDraftTo.trim() || !scheduleDraftSubject.trim() || !scheduleDraftBody.trim())) {
      setScheduleDialogError(!scheduleDraftTo.trim()
        ? "The candidate profile does not have a valid email address. Update the candidate profile before sending."
        : "The invitation draft is incomplete. Regenerate the draft or complete its subject and body.");
      return;
    }
    const scheduleIso = kolkataLocalToUtcIso(scheduleDate, scheduleTime);
    if (!scheduleIso) {
      setScheduleDialogError("The interview date or time is invalid. Use DD-MM-YYYY and a valid IST time.");
      return;
    }

    setBusyId(scheduleApp.id);
    setError(null);
    setScheduleDialogError(null);
    setSuccess(null);
    const previousApplications = localApplications;
    let scheduleSaved = false;
    let inviteStarted = false;
    const optimisticUpdated: ApplicationRow = {
      ...scheduleApp,
      stage: "Interview",
      interview_scheduled: true,
      interview_datetime: scheduleIso,
      updated_at: new Date().toISOString(),
    };
    try {
      let updated = scheduleApp;
      if (!(sendInvite && scheduleDeliveryRetry)) {
        setScheduleActionState("saving");
        optimisticallyPatchApplication(scheduleApp.id, optimisticUpdated);
        onStageUpdated(optimisticUpdated);
        updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: scheduleApp.id,
            stage: "Interview",
            interview_scheduled: true,
            interview_datetime: scheduleIso,
            interview_duration_minutes: scheduleDurationMinutes,
            interview_attendee_emails: scheduleAttendees,
            interview_status_note: scheduleNotes,
            send_email: false,
            skip_google_sync: true,
          }),
        });
        scheduleSaved = true;
        setScheduleApp(updated);
        reconcileLocalApplication(updated);
        onStageUpdated(updated);
        try {
          await saveChecklist(scheduleApp.id);
        } catch (checkErr: any) {
          if (!sendInvite) {
            setScheduleDialogError(checkErr?.message || "Schedule saved, but checklist notes could not be saved.");
            return;
          }
        }
      } else {
        scheduleSaved = true;
      }

      let inviteResult:
        | { operation_status?: string; delivery_channel?: string; delivery_warning?: string | null; calendar_sync_status?: string; meet_link?: string | null; external_calendar_event_id?: string | null }
        | null = null;
      if (sendInvite) {
        inviteStarted = true;
        setScheduleActionState("creating_google_event");
        inviteResult = await apiFetchJson(`/api/applications/${scheduleApp.id}/send-interview-invite`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to: scheduleDraftTo,
            cc: scheduleDraftCc,
            subject: scheduleDraftSubject,
            body: appendMeetingDetailsToBody(scheduleDraftBody, {
              meetLink: updated.meet_link,
              meetingMode: scheduleMeetingMode,
              meetingLocation: scheduleMeetingLocation,
            }),
            invite_mode: "scheduled",
            meeting_mode: scheduleMeetingMode,
            meeting_location: scheduleMeetingLocation,
            duration_minutes: scheduleDurationMinutes,
            allow_email_fallback: false,
            idempotency_key: scheduleInviteIdempotencyRef.current,
          }),
        });
        if (inviteResult) reconcileLocalApplication({ ...updated, meet_link: inviteResult.meet_link ?? updated.meet_link, external_calendar_event_id: inviteResult.external_calendar_event_id ?? updated.external_calendar_event_id, calendar_sync_status: inviteResult.calendar_sync_status as ApplicationRow["calendar_sync_status"] });
        setScheduleActionState("sent");
      }
      setConfirmScheduleOpen(false);
      setScheduleOpen(false);
      setScheduleApp(null);
      setScheduleDate("");
      setScheduleTime("");
      setConfirmScheduleIso("");
      setScheduleSendEmail(false);
      setScheduleDeliveryRetry(false);
      setScheduleAttendees("");
      setScheduleMeetingLocation("");
      setScheduleNotes("");
      setScheduleDraftTo("");
      setScheduleDraftCc("");
      setScheduleDraftSubject("");
      setScheduleDraftBody("");
      setSuccess(
        sendInvite
          ? "Interview scheduled and Google Calendar invitation sent."
          : "Interview schedule saved without sending an invitation."
      );
    } catch (err: any) {
      if (!scheduleSaved) {
        flushSync(() => setLocalApplications(previousApplications));
        onStageUpdated(scheduleApp);
      }
      const message = inviteStarted
        ? `The schedule is saved, but Google could not send the invitation. ${err.message || "Test or reconnect Google Calendar, then retry."}`
        : scheduleSaved
          ? `The schedule is saved, but a follow-up step failed. ${err.message || ""}`.trim()
          : err.message || "The interview schedule could not be saved.";
      if (!notifyForbidden(err)) setScheduleDialogError(message);
      setScheduleActionState("failed");
      if (inviteStarted) setScheduleDeliveryRetry(true);
    } finally {
      setBusyId(null);
    }
  }

  function getLocalDateInputs(iso?: string | null) {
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
    const date = `${map.get("year")}-${map.get("month")}-${map.get("day")}`;
    const time = `${map.get("hour")}:${map.get("minute")}`;
    return { date, time };
  }

  function openRescheduleModal(app: ApplicationRow) {
    const { date, time } = getLocalDateInputs(app.interview_datetime);
    setRescheduleApp(app);
    setRescheduleDate(date);
    setRescheduleTime(time);
    setRescheduleSendEmail(false);
    setRescheduleDeliveryRetry(false);
    setRescheduleDialogError(null);
    setRescheduleActionState("idle");
    setRescheduleAttendees(Array.isArray(app.interview_attendee_emails) ? app.interview_attendee_emails.join(", ") : "");
    setRescheduleTimezone(ATS_TIMEZONE_LABEL);
    setRescheduleDurationMinutes(60);
    setRescheduleMeetingMode(app.meet_link ? "Google Meet" : "Manual");
    setRescheduleMeetingLocation("");
    setRescheduleNotes(app.interview_status_note || "");
    setRescheduleDraftTo("");
    setRescheduleDraftCc(Array.isArray(app.interview_attendee_emails) ? app.interview_attendee_emails.join(", ") : "");
    setRescheduleDraftSubject("");
    setRescheduleDraftBody("");
    setRescheduleDraftError(null);
    setRescheduleDraftSource(null);
    rescheduleDraftKeyRef.current = "";
    rescheduleDraftEditedRef.current = false;
    rescheduleInviteIdempotencyRef.current = crypto.randomUUID();
    setRescheduleOpen(true);
    setError(null);
    void loadChecklist(app.id);
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const generateRescheduleInviteDraft = useCallback(async (force = false) => {
    if (!rescheduleApp || !rescheduleDate || !rescheduleTime) return;
    const key = JSON.stringify({
      appId: rescheduleApp.id,
      rescheduleDate,
      rescheduleTime,
      rescheduleTimezone,
      rescheduleDurationMinutes,
      rescheduleMeetingMode,
      rescheduleMeetingLocation,
      rescheduleAttendees,
      rescheduleNotes,
    });
    if (!force && rescheduleDraftEditedRef.current) return;
    if (!force && rescheduleDraftKeyRef.current === key) return;
    rescheduleDraftKeyRef.current = key;
    setRescheduleDraftBusy(true);
    setRescheduleDraftError(null);
    try {
      const iso = kolkataLocalToUtcIso(rescheduleDate, rescheduleTime);
      if (!iso) {
        setRescheduleDraftError("Invalid interview date/time.");
        return;
      }
      const data = await apiFetchJson<{
        subject?: string;
        body?: string;
        defaultTo?: string;
        defaultCc?: string[];
        source?: "ai" | "fallback";
      }>(`/api/applications/${rescheduleApp.id}/draft-interview-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          interviewDatetime: iso,
          timezoneLabel: rescheduleTimezone,
          durationMinutes: rescheduleDurationMinutes,
          meetingMode: rescheduleMeetingMode,
          meetingLocation: rescheduleMeetingLocation,
          panelEmails: rescheduleAttendees,
          notes: rescheduleNotes,
          meetLink: rescheduleApp.meet_link || null,
          isReschedule: true,
        }),
      });
      if (typeof data.subject === "string") setRescheduleDraftSubject(data.subject);
      if (typeof data.body === "string") setRescheduleDraftBody(data.body);
      if (typeof data.defaultTo === "string") setRescheduleDraftTo(data.defaultTo);
      if (Array.isArray(data.defaultCc)) setRescheduleDraftCc(data.defaultCc.join(", "));
      setRescheduleDraftSource(data.source ?? null);
      if (!force) rescheduleDraftEditedRef.current = false;
    } catch (err: any) {
      setRescheduleDraftError(err?.message || "Failed to generate interview invite draft.");
    } finally {
      setRescheduleDraftBusy(false);
    }
  }, [
    rescheduleApp,
    rescheduleDate,
    rescheduleTime,
    rescheduleTimezone,
    rescheduleDurationMinutes,
    rescheduleMeetingMode,
    rescheduleMeetingLocation,
    rescheduleAttendees,
    rescheduleNotes,
  ]);

  useEffect(() => {
    if (!scheduleOpen || !scheduleApp || !scheduleDate || !scheduleTime) return;
    const timer = window.setTimeout(() => {
      void generateScheduleInviteDraft();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    scheduleOpen,
    scheduleApp,
    scheduleDate,
    scheduleTime,
    scheduleTimezone,
    scheduleDurationMinutes,
    scheduleMeetingMode,
    scheduleMeetingLocation,
    scheduleAttendees,
    scheduleNotes,
    generateScheduleInviteDraft,
  ]);

  useEffect(() => {
    if (!rescheduleOpen || !rescheduleApp || !rescheduleDate || !rescheduleTime) return;
    const timer = window.setTimeout(() => {
      void generateRescheduleInviteDraft();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    rescheduleOpen,
    rescheduleApp,
    rescheduleDate,
    rescheduleTime,
    rescheduleTimezone,
    rescheduleDurationMinutes,
    rescheduleMeetingMode,
    rescheduleMeetingLocation,
    rescheduleAttendees,
    rescheduleNotes,
    generateRescheduleInviteDraft,
  ]);

  async function submitInterviewReschedule(sendInvite = false) {
    if (!rescheduleApp) return;
    if (!rescheduleDate || !rescheduleTime) {
      setRescheduleDialogError("Select a valid interview date and time before continuing.");
      return;
    }
    if (sendInvite && (!rescheduleDraftTo.trim() || !rescheduleDraftSubject.trim() || !rescheduleDraftBody.trim())) {
      setRescheduleDialogError(!rescheduleDraftTo.trim()
        ? "The candidate profile does not have a valid email address. Update the candidate profile before sending."
        : "The updated invitation draft is incomplete. Regenerate it or complete its subject and body.");
      return;
    }

    const iso = kolkataLocalToUtcIso(rescheduleDate, rescheduleTime);
    if (!iso) {
      setRescheduleDialogError("The interview date or time is invalid. Use DD-MM-YYYY and a valid IST time.");
      return;
    }
    setBusyId(rescheduleApp.id);
    setError(null);
    setRescheduleDialogError(null);
    let scheduleSaved = false;
    let inviteStarted = false;
    try {
      let updated = rescheduleApp;
      if (!(sendInvite && rescheduleDeliveryRetry)) {
        setRescheduleActionState("saving");
        updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: rescheduleApp.id,
            interview_datetime: iso,
            interview_duration_minutes: rescheduleDurationMinutes,
            interview_attendee_emails: rescheduleAttendees,
            interview_status_note: rescheduleNotes,
            reminder_sent: false,
            send_email: false,
            skip_google_sync: true,
          }),
        });
        scheduleSaved = true;
        setRescheduleApp(updated);
        reconcileLocalApplication(updated);
        onStageUpdated(updated);
        try {
          await saveChecklist(rescheduleApp.id);
        } catch (checkErr: any) {
          if (!sendInvite) {
            setRescheduleDialogError(checkErr?.message || "New time saved, but checklist notes could not be saved.");
            return;
          }
        }
      } else {
        scheduleSaved = true;
      }

      let inviteResult:
        | { operation_status?: string; delivery_channel?: string; delivery_warning?: string | null; calendar_sync_status?: string; meet_link?: string | null; external_calendar_event_id?: string | null }
        | null = null;
      if (sendInvite) {
        inviteStarted = true;
        setRescheduleActionState("creating_google_event");
        inviteResult = await apiFetchJson(`/api/applications/${rescheduleApp.id}/send-interview-invite`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to: rescheduleDraftTo,
            cc: rescheduleDraftCc,
            subject: rescheduleDraftSubject,
            body: appendMeetingDetailsToBody(rescheduleDraftBody, {
              meetLink: updated.meet_link,
              meetingMode: rescheduleMeetingMode,
              meetingLocation: rescheduleMeetingLocation,
            }),
            invite_mode: "rescheduled",
            meeting_mode: rescheduleMeetingMode,
            meeting_location: rescheduleMeetingLocation,
            duration_minutes: rescheduleDurationMinutes,
            allow_email_fallback: false,
            idempotency_key: rescheduleInviteIdempotencyRef.current,
          }),
        });
        if (inviteResult) reconcileLocalApplication({ ...updated, meet_link: inviteResult.meet_link ?? updated.meet_link, external_calendar_event_id: inviteResult.external_calendar_event_id ?? updated.external_calendar_event_id, calendar_sync_status: inviteResult.calendar_sync_status as ApplicationRow["calendar_sync_status"] });
        setRescheduleActionState("sent");
      }
      setRescheduleOpen(false);
      setRescheduleApp(null);
      setRescheduleDate("");
      setRescheduleTime("");
      setRescheduleDurationMinutes(60);
      setRescheduleSendEmail(false);
      setRescheduleDeliveryRetry(false);
      setRescheduleAttendees("");
      setRescheduleMeetingLocation("");
      setRescheduleNotes("");
      setRescheduleDraftTo("");
      setRescheduleDraftCc("");
      setRescheduleDraftSubject("");
      setRescheduleDraftBody("");
      setSuccess(
        sendInvite
          ? "Interview rescheduled and Google Calendar update sent."
          : "Updated interview schedule saved without sending an invitation."
      );
    } catch (err: any) {
      const message = inviteStarted
        ? `The new time is saved, but Google could not update the invitation. ${err.message || "Test or reconnect Google Calendar, then retry."}`
        : scheduleSaved
          ? `The new time is saved, but a follow-up step failed. ${err.message || ""}`.trim()
          : err.message || "The interview could not be rescheduled.";
      if (!notifyForbidden(err)) setRescheduleDialogError(message);
      setRescheduleActionState("failed");
      if (inviteStarted) setRescheduleDeliveryRetry(true);
    } finally {
      setBusyId(null);
    }
  }

  async function updateInterviewSubstatus(
    app: ApplicationRow,
    substatus: NonNullable<ApplicationRow["interview_substatus"]>
  ) {
    setBusyId(app.id);
    setError(null);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: app.id,
          stage: "Interview",
          interview_scheduled: false,
          reminder_sent: false,
          interview_no_show: substatus === "no_show",
          interview_substatus: substatus,
        }),
      });
      reconcileLocalApplication(updated);
      onStageUpdated(updated);
      setSuccess(
        substatus === "completed_followup"
          ? "Interview marked completed. Follow-up for next round is pending."
          : "Candidate marked as no-show."
      );
      setDecisionOpen(false);
      setDecisionApp(null);
      setDrawerApp(null);
    } catch (err: any) {
      if (!notifyForbidden(err)) setError(err.message || "Failed to update interview status");
    } finally {
      setBusyId(null);
    }
  }

  async function takeInterviewDecision(
    app: ApplicationRow,
    decision: "next_round" | "final_selected" | "rejected",
    audience: "client" | "internal" = "client"
  ) {
    setUndoStage(null);
    if (decision === "rejected") {
      const shouldSendEmail = decisionSendEmail;
      setDecisionOpen(false);
      setDecisionApp(null);
      setDecisionSendEmail(false);
      setPendingReject({ kind: "interview", app, sendEmail: shouldSendEmail });
      return;
    }
    setBusyId(app.id);
    setError(null);
    setSuccess(null);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: app.id,
          interview_decision: decision,
          send_email: decisionSendEmail,
          interview_decision_audience: decisionSendEmail ? audience : "internal",
        }),
      });
      reconcileLocalApplication(updated);
      onStageUpdated(updated);
      if (decision === "next_round")
        setSuccess(
          audience === "internal"
            ? "Moved to next round (internal — no candidate email)."
            : decisionSendEmail
              ? "Moved to next round and candidate email sent."
              : "Moved to next round."
        );
      if (decision === "final_selected")
        setSuccess(
          audience === "internal"
            ? "Marked selected (internal — no candidate email)."
            : decisionSendEmail
              ? "Candidate marked selected and email sent."
              : "Candidate marked selected and moved from Interview."
        );
      setDecisionOpen(false);
      setDecisionApp(null);
    } catch (err: any) {
      if (!notifyForbidden(err)) setError(err.message || "Failed to update interview decision");
    } finally {
      setBusyId(null);
    }
  }

  /** Reject paths (menu → Rejected, drag → Rejected, interview decision) must always send disposition_reason_id — enforced by API and DispositionReasonModal. */
  async function submitRejectDisposition(reasonId: number) {
    if (!pendingReject) return;
    if (!Number.isFinite(reasonId) || reasonId <= 0) {
      setError("Select a disposition reason before rejecting.");
      return;
    }
    const app = pendingReject.app;
    setBusyId(app.id);
    setError(null);
    try {
      if (pendingReject.kind === "interview") {
        const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: app.id,
            interview_decision: "rejected",
            send_email: pendingReject.sendEmail === true,
            disposition_reason_id: reasonId,
          }),
        });
        reconcileLocalApplication(updated);
        onStageUpdated(updated);
        setSuccess(pendingReject.sendEmail ? "Candidate marked rejected and candidate email sent." : "Candidate marked rejected at current round.");
      } else {
        // `stage` + `drag` both PATCH stage to Rejected with audit reason (no PATCH is sent until the user picks a reason).
        const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: app.id,
            stage: "Rejected",
            disposition_reason_id: reasonId,
          }),
        });
        reconcileLocalApplication(updated);
        onStageUpdated(updated);
        setSuccess("Candidate moved to Rejected.");
      }
      setPendingReject(null);
    } catch (err: any) {
      if (!notifyForbidden(err)) setError(err.message || "Failed to update");
    } finally {
      setBusyId(null);
    }
  }

  async function patchAssignedRecruiter(app: ApplicationRow, newUserId: number | null) {
    setBusyId(app.id);
    setError(null);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: app.id, assigned_recruiter_user_id: newUserId }),
      });
      onStageUpdated(updated);
      setLocalApplications((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)));
      setSuccess(newUserId == null ? "Owner cleared." : "Owner updated.");
      setChangeRecruiterApp(null);
    } catch (err: unknown) {
      if (!notifyForbidden(err)) {
        setError(err instanceof Error ? err.message : "Failed to update owner");
      }
    } finally {
      setBusyId(null);
    }
  }

  async function confirmRemoveFromPipeline(app: ApplicationRow) {
    setBusyId(app.id);
    setError(null);
    try {
      await apiFetchJson(`/api/applications/${app.id}`, { method: "DELETE" });
      setLocalApplications((prev) => prev.filter((x) => x.id !== app.id));
      onApplicationRemoved?.(app.id);
      setRemoveConfirmApp(null);
      setSuccess("Removed from pipeline.");
    } catch (err: unknown) {
      if (!notifyForbidden(err)) {
        setError(err instanceof Error ? err.message : "Failed to remove");
      }
    } finally {
      setBusyId(null);
    }
  }

  async function resendScreeningTest(applicationId: number) {
    if (!canManage) {
      setError("You need pipeline.manage permission to resend tests.");
      return;
    }
    setBusyId(applicationId);
    setError(null);
    setSuccess(null);
    try {
      await apiFetchJson(`/api/screening-tests/by-application/${applicationId}/resend`, {
        method: "POST",
      });
      setSuccess("Screening test resent.");
      const latest = await apiFetchJson<{ test: ScreeningTestSummary | null }>(
        `/api/screening-tests/by-application/${applicationId}`
      );
      setScreeningByApplication((prev) => ({ ...prev, [applicationId]: latest.test || null }));
    } catch (err: any) {
      if (!notifyForbidden(err)) setError(err.message || "Failed to resend screening test");
    } finally {
      setBusyId(null);
    }
  }

  function buildCardActionItems(a: ApplicationRow, stage: Stage): RowActionItem[] {
    const items: RowActionItem[] = [];
    items.push({
      type: "button",
      label: "Application details…",
      onClick: () => setDrawerApp(a),
    });
    items.push({
      type: "button",
      label: "Draft / send email…",
      icon: <Mail className="h-3.5 w-3.5" />,
      onClick: () => setEmailModalApp(a),
    });
    if (stage === "Interview") {
      if (a.interview_datetime) {
        items.push({
          type: "button",
          label: "Reschedule interview",
          icon: <Calendar className="h-3.5 w-3.5" />,
          onClick: () => openRescheduleModal(a),
        });
      } else {
        items.push({
          type: "button",
          label: "Schedule interview",
          icon: <Calendar className="h-3.5 w-3.5" />,
          onClick: () => openScheduleModal(a),
        });
      }
      items.push({
        type: "button",
        label: "Interview decision…",
        icon: <ClipboardList className="h-3.5 w-3.5" />,
        onClick: () => {
          setDecisionApp(a);
          setDecisionAudience("client");
          setDecisionSendEmail(false);
          setDecisionOpen(true);
        },
      });
      if (a.interview_substatus !== "completed_followup") {
        items.push({
          type: "button",
          label: "Mark completed",
          onClick: () => void updateInterviewSubstatus(a, "completed_followup"),
        });
      }
      if (a.interview_substatus !== "no_show") {
        items.push({
          type: "button",
          label: "Mark no show",
          onClick: () => void updateInterviewSubstatus(a, "no_show"),
        });
      }
    } else {
      for (const s of nextStages(stage)) {
        items.push({
          type: "button",
          label: s === "Interview" ? "Move to Interview" : `Move to ${s}`,
          onClick: () => {
            if (s === "Interview") openScheduleModal(a);
            else void updateStage(a.id, s);
          },
        });
      }
      if (stage === "Screening" || stage === "Screening Failed") {
        items.push({
          type: "button",
          label: "Resend screening test",
          onClick: () => resendScreeningTest(a.id),
        });
      }
      if (stage === "Selected") {
        items.push({
          type: "button",
          label: a.onboarding_status ? "Resend onboarding link…" : "Send onboarding link…",
          onClick: () => setOnboardingApp(a),
        });
      }
    }
    if (canManage) {
      items.push({
        type: "button",
        label: "Change recruiter…",
        onClick: () => {
          setChangeRecruiterApp(a);
          setChangeRecruiterUserId(
            a.assigned_recruiter_user_id != null ? String(a.assigned_recruiter_user_id) : ""
          );
        },
      });
      items.push({
        type: "button",
        label: "Remove from pipeline",
        onClick: () => setRemoveConfirmApp(a),
      });
    }
    return items;
  }

  return (
    <div className="space-y-3">
      {emailModalApp ? (
        <ApplicationEmailModal application={emailModalApp} onClose={() => setEmailModalApp(null)} />
      ) : null}
      {onboardingApp ? (
        <OnboardingLinkModal
          application={onboardingApp}
          onClose={() => setOnboardingApp(null)}
          onSent={() => {
            setSuccess("Onboarding link sent.");
            setOnboardingApp(null);
          }}
        />
      ) : null}
      {toast ? (
        <Toast
          message={toast.message}
          detail={toast.detail}
          variant={toast.variant}
          onClose={() => setToast(null)}
          autoHideMs={toast.autoHideMs ?? (toast.variant === "success" ? 1000 : 3500)}
        />
      ) : null}
      <PipelineApplicationDrawer
        app={drawerApp}
        currentUserId={currentUserId}
        onClose={() => setDrawerApp(null)}
        onSchedule={() => {
          if (drawerApp) openScheduleModal(drawerApp);
        }}
        onReschedule={() => {
          if (drawerApp) openRescheduleModal(drawerApp);
        }}
        onDecision={() => {
          if (drawerApp) {
            setDecisionApp(drawerApp);
            setDecisionAudience("client");
            setDecisionSendEmail(false);
            setDecisionOpen(true);
          }
        }}
        onMarkCompleted={() => {
          if (drawerApp) void updateInterviewSubstatus(drawerApp, "completed_followup");
        }}
        onMarkNoShow={() => {
          if (drawerApp) void updateInterviewSubstatus(drawerApp, "no_show");
        }}
        onEmail={() => {
          if (drawerApp) setEmailModalApp(drawerApp);
        }}
      />
      <DispositionReasonModal
        open={pendingReject !== null}
        reasonSet="application_reject"
        title={pendingReject?.kind === "interview" ? "Interview rejection reason" : "Move to Rejected"}
        description="Select a disposition reason. It is stored for audit and reporting."
        confirmLabel={pendingReject?.kind === "interview" ? "Reject candidate" : "Confirm"}
        onClose={() => setPendingReject(null)}
        onConfirm={async (rid) => {
          await submitRejectDisposition(rid);
        }}
      />

      {changeRecruiterApp && (
        <ViewportPortal onClose={() => setChangeRecruiterApp(null)} busy={busyId === changeRecruiterApp.id}>
          <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4">
            <button
              type="button"
              className="absolute inset-0 bg-black/40"
              aria-label="Close"
              data-viewport-close
            />
            <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
              <h3 className="text-lg font-semibold text-slate-900">Change recruiter (owner)</h3>
              <p className="mt-1 text-sm text-slate-600">
                {changeRecruiterApp.candidate_full_name} — {changeRecruiterApp.job_title}
              </p>
              <label className="mt-4 block text-sm font-medium text-slate-700">Accountable recruiter</label>
              <SearchableSelect
                className="mt-2 w-full"
                value={changeRecruiterUserId}
                onChange={setChangeRecruiterUserId}
                placeholder="Select recruiter"
                options={[
                  { value: "", label: "Unassigned" },
                  ...recruiters.map((r) => ({
                    value: String(r.id),
                    label: r.full_name,
                  })),
                ]}
              />
              <div className="mt-6 flex justify-end gap-2">
                <button
                  type="button"
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  onClick={() => setChangeRecruiterApp(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  disabled={busyId === changeRecruiterApp.id}
                  onClick={() =>
                    void patchAssignedRecruiter(
                      changeRecruiterApp,
                      changeRecruiterUserId === "" ? null : Number(changeRecruiterUserId)
                    )
                  }
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        </ViewportPortal>
      )}

      {removeConfirmApp && (
        <ViewportPortal onClose={() => setRemoveConfirmApp(null)} busy={busyId === removeConfirmApp.id}>
          <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4">
            <button
              type="button"
              className="absolute inset-0 bg-black/40"
              aria-label="Close"
              data-viewport-close
            />
            <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
              <h3 className="text-lg font-semibold text-slate-900">Remove from pipeline?</h3>
              <p className="mt-2 text-sm text-slate-600">
                This removes the application for{" "}
                <strong>{removeConfirmApp.candidate_full_name}</strong> on{" "}
                <strong>{removeConfirmApp.job_title}</strong>. The candidate profile is not deleted.
              </p>
              <div className="mt-6 flex justify-end gap-2">
                <button
                  type="button"
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  onClick={() => setRemoveConfirmApp(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  disabled={busyId === removeConfirmApp.id}
                  onClick={() => void confirmRemoveFromPipeline(removeConfirmApp)}
                >
                  Remove
                </button>
              </div>
            </div>
          </div>
        </ViewportPortal>
      )}

      {success && (
        <div className="flex flex-wrap items-center gap-2 text-emerald-700 text-sm font-medium">
          <span>{success}</span>
          {undoStage ? (
            <button
              type="button"
              className="rounded-lg border border-emerald-300 bg-white px-2 py-0.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-50"
              onClick={() => void revertLastStageMove()}
            >
              Undo
            </button>
          ) : null}
        </div>
      )}

      {scheduleOpen && scheduleApp && (
        <ViewportPortal onClose={() => setScheduleOpen(false)} busy={busyId === scheduleApp.id} dirty={Boolean(scheduleDate || scheduleTime || scheduleDraftBody)}>
        <div className="fixed inset-0 z-[var(--ats-layer-dialog)]" role="dialog" aria-modal="true" aria-label="Schedule interview">
          <div data-viewport-close className="absolute inset-0 bg-black/30" />
          <div className="absolute inset-0 flex items-center justify-center p-0 sm:p-4">
            <div className="h-full w-full max-w-3xl overflow-y-auto bg-white p-4 shadow-md sm:h-auto sm:max-h-[92vh] sm:rounded-2xl sm:border sm:border-slate-200 sm:p-6">
              <div className="sticky -top-4 z-10 -mx-4 flex items-start justify-between gap-6 border-b border-slate-100 bg-white px-4 pb-4 pt-1 sm:-top-6 sm:-mx-6 sm:px-6">
                <div>
                  <div className="text-lg font-semibold">Schedule Interview</div>
                  <div className="text-sm text-slate-600">
                    {scheduleApp.candidate_full_name} — {scheduleApp.job_title}
                  </div>
                </div>
                <button
                  data-viewport-close
                  type="button"
                  onClick={() => setScheduleOpen(false)}
                  className="rounded-xl border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 transition-all duration-200"
                  disabled={busyId === scheduleApp.id}
                >
                  Close
                </button>
              </div>

              {scheduleDialogError ? (
                <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">
                  <div className="font-semibold">Interview invitation needs attention</div>
                  <div className="mt-1">{scheduleDialogError}</div>
                  {!scheduleDraftTo.trim() ? <Link href={`/candidates/${scheduleApp.candidate_id}`} className="mt-2 inline-flex font-semibold text-rose-900 underline">Open candidate profile</Link> : null}
                </div>
              ) : null}
              {scheduleDraftBusy || scheduleActionState !== "idle" ? (
                <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800" aria-live="polite">
                  {scheduleDraftBusy ? "Generating the recruiter invitation draft..." : scheduleActionState === "saving" ? "Saving the interview schedule..." : scheduleActionState === "creating_google_event" ? "Creating the Google Calendar event and Meet invitation..." : scheduleActionState === "sent" ? "Google invitation sent." : "Invitation delivery failed. The saved schedule is ready for retry."}
                </div>
              ) : null}

              <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Date</label>
                  <DatePicker value={scheduleDate} onChange={setScheduleDate} disabled={busyId === scheduleApp.id} aria-label="Interview date" />
                </div>
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Time</label>
                  <TimePicker value={scheduleTime} onChange={setScheduleTime} disabled={busyId === scheduleApp.id} />
                </div>
                <div>
                  <SearchableSelect
                    className="w-full mt-2"
                    value={String(scheduleDurationMinutes)}
                    onChange={(val) => setScheduleDurationMinutes(Number(val) as 15 | 30 | 45 | 60)}
                    options={[
                      { value: "15", label: "15 minutes" },
                      { value: "30", label: "30 minutes" },
                      { value: "45", label: "45 minutes" },
                      { value: "60", label: "1 hour" },
                    ]}
                  />
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Display timezone</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={scheduleTimezone}
                    disabled
                    placeholder={ATS_TIMEZONE_LABEL}
                  />
                </div>
                <div>
                  <SearchableSelect
                    className="w-full mt-2"
                    value={scheduleMeetingMode}
                    onChange={setScheduleMeetingMode}
                    options={[
                      { value: "Google Meet", label: "Google Meet" },
                      { value: "Phone", label: "Phone" },
                      { value: "On-site", label: "On-site" },
                      { value: "Virtual", label: "Virtual" },
                    ]}
                  />
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Location / access details</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={scheduleMeetingLocation}
                    onChange={(e) => setScheduleMeetingLocation(e.target.value)}
                    disabled={busyId === scheduleApp.id}
                    placeholder="Office address, dial-in note, lobby instructions..."
                  />
                </div>
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Recruiter notes</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={scheduleNotes}
                    onChange={(e) => setScheduleNotes(e.target.value)}
                    disabled={busyId === scheduleApp.id}
                    placeholder="Optional note for the invite"
                  />
                </div>
              </div>

              <div className="mt-4">
                <label className="block mb-1 text-sm text-gray-600">Internal panel emails</label>
                <textarea
                  className="min-h-[88px] w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={scheduleAttendees}
                  onChange={(e) => setScheduleAttendees(e.target.value)}
                  placeholder="panel1@aasthix.com, panel2@aasthix.com"
                  disabled={busyId === scheduleApp.id}
                />
                <p className="mt-1 text-xs text-slate-500">
                  {calendarStatus?.shared_google?.connected
                    ? `Google Meet invite will be created from ${calendarStatus.shared_google.account_email || "the shared Google account"} and sent to the candidate plus these attendees.`
                    : "Google Calendar is not connected. You can save the schedule, but sending requires connecting the shared Google account in Settings."}
                </p>
              </div>

              <div className="mt-4 rounded-xl border border-slate-200 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">Interview Questions Checklist</div>
                {checklistLoading ? <div className="mt-2 text-xs text-slate-500">Loading checklist...</div> : null}
                <div className="mt-2 max-h-44 space-y-2 overflow-y-auto pr-1">
                  {checklist.map((item, idx) => (
                    <div key={item.question_id} className="rounded-lg border border-slate-200 p-2">
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={Boolean(item.asked)}
                          onChange={(e) =>
                            setChecklist((prev) => prev.map((x, i) => (i === idx ? { ...x, asked: e.target.checked } : x)))
                          }
                        />
                        <span className="text-xs font-medium text-slate-800">
                          [{item.category}] {item.question}
                        </span>
                      </label>
                      <textarea
                        className="mt-2 w-full rounded-lg border border-slate-200 px-2 py-1 text-xs"
                        placeholder="Notes..."
                        value={item.notes || ""}
                        onChange={(e) =>
                          setChecklist((prev) => prev.map((x, i) => (i === idx ? { ...x, notes: e.target.value } : x)))
                        }
                      />
                      <div className="mt-2 flex items-center gap-2 text-xs text-slate-600">
                        <SearchableSelect
                          className="mt-1 min-w-[120px]"
                          value={item.rating != null ? String(item.rating) : ""}
                          onChange={(val) => {
                            setChecklist((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, rating: val === "" ? null : Number(val) } : x
                              )
                            );
                          }}
                          placeholder="—"
                          options={[
                            { value: "", label: "—" },
                            ...[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) })),
                          ]}
                        />
                      </div>
                    </div>
                  ))}
                  {!checklistLoading && checklist.length === 0 ? (
                    <div className="text-xs text-slate-500">No job questions configured.</div>
                  ) : null}
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-slate-200 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">Interview invite email</div>
                    <div className="text-xs text-slate-500">
                      Auto-generated from the JD and your calendar details. You can edit before sending.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      scheduleDraftEditedRef.current = false;
                      void generateScheduleInviteDraft(true);
                    }}
                    disabled={scheduleDraftBusy || busyId === scheduleApp.id || !scheduleDate || !scheduleTime}
                    className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {scheduleDraftBusy ? "Generating..." : "Regenerate draft"}
                  </button>
                </div>
                {scheduleDraftError ? (
                  <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                    {scheduleDraftError}
                  </div>
                ) : null}
                <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block mb-1 text-sm text-gray-600">To</label>
                    <input
                      type="text"
                      className="w-full rounded-xl border border-gray-300 bg-slate-50 px-3 py-2 text-sm text-slate-700"
                      value={scheduleDraftTo}
                      readOnly
                      aria-readonly="true"
                    />
                    <p className="mt-1 text-xs text-slate-500">Locked to the candidate profile email.</p>
                  </div>
                  <div>
                    <label className="block mb-1 text-sm text-gray-600">CC panel members</label>
                    <input
                      type="text"
                      className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                      value={scheduleDraftCc}
                      onChange={(e) => setScheduleDraftCc(e.target.value)}
                      disabled={busyId === scheduleApp.id}
                    />
                  </div>
                </div>
                <div className="mt-3">
                  <label className="block mb-1 text-sm text-gray-600">Subject</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={scheduleDraftSubject}
                    onChange={(e) => {
                      scheduleDraftEditedRef.current = true;
                      setScheduleDraftSubject(e.target.value);
                    }}
                    disabled={busyId === scheduleApp.id}
                  />
                </div>
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label className="block text-sm text-gray-600">Body</label>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {scheduleDraftSource === "ai" ? "Draft generated from JD" : scheduleDraftSource === "fallback" ? "Fallback template used" : "Waiting for details"}
                    </span>
                  </div>
                  <textarea
                    className="min-h-[220px] w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={scheduleDraftBody}
                    onChange={(e) => {
                      scheduleDraftEditedRef.current = true;
                      setScheduleDraftBody(e.target.value);
                    }}
                    disabled={busyId === scheduleApp.id}
                  />
                </div>
              </div>

              <div className="sticky -bottom-4 z-10 -mx-4 mt-6 flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-white px-4 pb-1 pt-4 sm:-bottom-6 sm:-mx-6 sm:px-6 sm:pb-2">
                <button
                  type="button"
                  onClick={() => void submitInterviewSchedule(false)}
                  disabled={busyId === scheduleApp.id || checklistSaving}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {busyId === scheduleApp.id || checklistSaving ? "Scheduling..." : "Create schedule only"}
                </button>
                <button
                  type="button"
                  onClick={() => void submitInterviewSchedule(true)}
                  disabled={busyId === scheduleApp.id || checklistSaving}
                  className="rounded-xl bg-blue-600 text-white px-4 py-2 text-sm font-semibold hover:bg-blue-700 transition-all duration-200 disabled:opacity-50"
                >
                  {busyId === scheduleApp.id || checklistSaving ? "Sending..." : scheduleDeliveryRetry ? "Retry invitation" : "Create schedule + send invite"}
                </button>
              </div>
            </div>
          </div>
        </div>
        </ViewportPortal>
      )}

      {rescheduleOpen && rescheduleApp && (
        <ViewportPortal onClose={() => setRescheduleOpen(false)} busy={busyId === rescheduleApp.id} dirty={Boolean(rescheduleDate || rescheduleTime || rescheduleDraftBody)}>
        <div className="fixed inset-0 z-[var(--ats-layer-dialog)]" role="dialog" aria-modal="true" aria-label="Reschedule interview">
          <div data-viewport-close className="absolute inset-0 bg-black/30" />
          <div className="absolute inset-0 flex items-center justify-center p-0 sm:p-4">
            <div className="h-full w-full max-w-3xl overflow-y-auto bg-white p-4 shadow-md sm:h-auto sm:max-h-[92vh] sm:rounded-2xl sm:border sm:border-slate-200 sm:p-6">
              <div className="sticky -top-4 z-10 -mx-4 flex items-start justify-between gap-6 border-b border-slate-100 bg-white px-4 pb-4 pt-1 sm:-top-6 sm:-mx-6 sm:px-6">
                <div>
                  <div className="text-lg font-semibold">Reschedule Interview</div>
                  <div className="text-sm text-slate-600">
                    {rescheduleApp.candidate_full_name} — {rescheduleApp.job_title}
                  </div>
                </div>
                <button
                  data-viewport-close
                  type="button"
                  onClick={() => setRescheduleOpen(false)}
                  className="rounded-xl border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 transition-all duration-200"
                  disabled={busyId === rescheduleApp.id}
                >
                  Close
                </button>
              </div>

              {rescheduleDialogError ? (
                <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">
                  <div className="font-semibold">Updated invitation needs attention</div>
                  <div className="mt-1">{rescheduleDialogError}</div>
                  {!rescheduleDraftTo.trim() ? <Link href={`/candidates/${rescheduleApp.candidate_id}`} className="mt-2 inline-flex font-semibold text-rose-900 underline">Open candidate profile</Link> : null}
                </div>
              ) : null}
              {rescheduleDraftBusy || rescheduleActionState !== "idle" ? (
                <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800" aria-live="polite">
                  {rescheduleDraftBusy ? "Generating the updated invitation draft..." : rescheduleActionState === "saving" ? "Saving the new interview time..." : rescheduleActionState === "creating_google_event" ? "Updating the Google Calendar event and invitation..." : rescheduleActionState === "sent" ? "Google invitation updated." : "Invitation update failed. The new time is saved and ready for retry."}
                </div>
              ) : null}

              <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Date</label>
                  <DatePicker value={rescheduleDate} onChange={setRescheduleDate} disabled={busyId === rescheduleApp.id} aria-label="Reschedule date" />
                </div>
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Time</label>
                  <TimePicker value={rescheduleTime} onChange={setRescheduleTime} disabled={busyId === rescheduleApp.id} />
                </div>
                <div>
                  <SearchableSelect
                    className="w-full mt-2"
                    value={String(rescheduleDurationMinutes)}
                    onChange={(val) => setRescheduleDurationMinutes(Number(val) as 15 | 30 | 45 | 60)}
                    options={[
                      { value: "15", label: "15 minutes" },
                      { value: "30", label: "30 minutes" },
                      { value: "45", label: "45 minutes" },
                      { value: "60", label: "1 hour" },
                    ]}
                  />
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Display timezone</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={rescheduleTimezone}
                    disabled
                    placeholder={ATS_TIMEZONE_LABEL}
                  />
                </div>
                <div>
                  <SearchableSelect
                    className="w-full mt-2"
                    value={rescheduleMeetingMode}
                    onChange={setRescheduleMeetingMode}
                    options={[
                      { value: "Google Meet", label: "Google Meet" },
                      { value: "Phone", label: "Phone" },
                      { value: "On-site", label: "On-site" },
                      { value: "Virtual", label: "Virtual" },
                    ]}
                  />
                </div>
              </div>

              <div className="mt-4">
                <label className="block mb-1 text-sm text-gray-600">Internal panel emails</label>
                <textarea
                  className="min-h-[88px] w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={rescheduleAttendees}
                  onChange={(e) => setRescheduleAttendees(e.target.value)}
                  placeholder="panel1@aasthix.com, panel2@aasthix.com"
                  disabled={busyId === rescheduleApp.id}
                />
                <p className="mt-1 text-xs text-slate-500">
                  {calendarStatus?.shared_google?.connected
                    ? "The shared Google Calendar will update the Meet invite for the candidate and these attendees."
                    : "Google Calendar is not connected. You can save the new time, but sending the update requires reconnecting Google in Settings."}
                </p>
              </div>

              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Location / access details</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={rescheduleMeetingLocation}
                    onChange={(e) => setRescheduleMeetingLocation(e.target.value)}
                    disabled={busyId === rescheduleApp.id}
                    placeholder="Office address, dial-in note, lobby instructions..."
                  />
                </div>
                <div>
                  <label className="block mb-1 text-sm text-gray-600">Recruiter notes</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={rescheduleNotes}
                    onChange={(e) => setRescheduleNotes(e.target.value)}
                    disabled={busyId === rescheduleApp.id}
                    placeholder="Optional note for the invite"
                  />
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-slate-200 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">Interview invite email</div>
                    <div className="text-xs text-slate-500">
                      Auto-generated from the JD and the updated calendar details. You can edit before sending.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      rescheduleDraftEditedRef.current = false;
                      void generateRescheduleInviteDraft(true);
                    }}
                    disabled={rescheduleDraftBusy || busyId === rescheduleApp.id || !rescheduleDate || !rescheduleTime}
                    className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {rescheduleDraftBusy ? "Generating..." : "Regenerate draft"}
                  </button>
                </div>
                {rescheduleDraftError ? (
                  <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                    {rescheduleDraftError}
                  </div>
                ) : null}
                <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block mb-1 text-sm text-gray-600">To</label>
                    <input
                      type="text"
                      className="w-full rounded-xl border border-gray-300 bg-slate-50 px-3 py-2 text-sm text-slate-700"
                      value={rescheduleDraftTo}
                      readOnly
                      aria-readonly="true"
                    />
                    <p className="mt-1 text-xs text-slate-500">Locked to the candidate profile email.</p>
                  </div>
                  <div>
                    <label className="block mb-1 text-sm text-gray-600">CC panel members</label>
                    <input
                      type="text"
                      className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                      value={rescheduleDraftCc}
                      onChange={(e) => setRescheduleDraftCc(e.target.value)}
                      disabled={busyId === rescheduleApp.id}
                    />
                  </div>
                </div>
                <div className="mt-3">
                  <label className="block mb-1 text-sm text-gray-600">Subject</label>
                  <input
                    type="text"
                    className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={rescheduleDraftSubject}
                    onChange={(e) => {
                      rescheduleDraftEditedRef.current = true;
                      setRescheduleDraftSubject(e.target.value);
                    }}
                    disabled={busyId === rescheduleApp.id}
                  />
                </div>
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label className="block text-sm text-gray-600">Body</label>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {rescheduleDraftSource === "ai" ? "Draft generated from JD" : rescheduleDraftSource === "fallback" ? "Fallback template used" : "Waiting for details"}
                    </span>
                  </div>
                  <textarea
                    className="min-h-[220px] w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={rescheduleDraftBody}
                    onChange={(e) => {
                      rescheduleDraftEditedRef.current = true;
                      setRescheduleDraftBody(e.target.value);
                    }}
                    disabled={busyId === rescheduleApp.id}
                  />
                </div>
              </div>

              <div className="sticky -bottom-4 z-10 -mx-4 mt-6 flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-white px-4 pb-1 pt-4 sm:-bottom-6 sm:-mx-6 sm:px-6 sm:pb-2">
                <button
                  type="button"
                  onClick={() => void submitInterviewReschedule(false)}
                  disabled={busyId === rescheduleApp.id}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {busyId === rescheduleApp.id ? "Rescheduling..." : "Save schedule only"}
                </button>
                <button
                  type="button"
                  onClick={() => void submitInterviewReschedule(true)}
                  disabled={busyId === rescheduleApp.id}
                  className="rounded-xl bg-blue-600 text-white px-4 py-2 text-sm font-semibold hover:bg-blue-700 transition-all duration-200 disabled:opacity-50"
                >
                  {busyId === rescheduleApp.id ? "Sending..." : rescheduleDeliveryRetry ? "Retry updated invitation" : "Save + send updated invite"}
                </button>
              </div>
            </div>
          </div>
        </div>
        </ViewportPortal>
      )}

      {decisionOpen && decisionApp ? (
        <ViewportPortal onClose={() => setDecisionOpen(false)} busy={busyId === decisionApp.id} dirty={decisionSendEmail}>
        <div className="fixed inset-0 z-[var(--ats-layer-dialog)]" role="dialog" aria-modal="true" aria-label="Interview decision">
          <div data-viewport-close className="absolute inset-0 bg-black/30 dark:bg-black/50" />
          <div className="absolute inset-0 flex items-center justify-center p-4">
            <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-600 dark:bg-slate-900">
              <div className="text-lg font-semibold text-slate-900 dark:text-slate-100">Interview Decision</div>
              <div className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                {decisionApp.candidate_full_name} — {decisionApp.job_title}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                Current: {decisionApp.current_interview_round_label || `Round ${decisionApp.current_interview_round_order || 0}`}
              </div>
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/80 p-3">
                <div className="text-xs font-semibold text-slate-700">Candidate email</div>
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-slate-800">
                  <input
                    type="checkbox"
                    checked={decisionSendEmail}
                    onChange={(e) => setDecisionSendEmail(e.target.checked)}
                  />
                  Send email to candidate
                </label>
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-slate-800">
                  <input
                    type="radio"
                    name="dec-aud"
                    checked={decisionAudience === "client"}
                    onChange={() => setDecisionAudience("client")}
                    disabled={!decisionSendEmail}
                  />
                  Client-facing (notify candidate)
                </label>
                <label className="mt-1 flex cursor-pointer items-center gap-2 text-sm text-slate-800">
                  <input
                    type="radio"
                    name="dec-aud"
                    checked={decisionAudience === "internal"}
                    onChange={() => setDecisionAudience("internal")}
                    disabled={!decisionSendEmail}
                  />
                  Internal only (audit only, no candidate email)
                </label>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => takeInterviewDecision(decisionApp, "next_round", decisionAudience)}
                  disabled={busyId === decisionApp.id}
                  className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                >
                  Client confirmed - Move to Next Round
                </button>
                <button
                  type="button"
                  onClick={() => takeInterviewDecision(decisionApp, "final_selected", decisionAudience)}
                  disabled={busyId === decisionApp.id}
                  className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                >
                  Final confirmed - Mark Selected
                </button>
                <button
                  type="button"
                  onClick={() => takeInterviewDecision(decisionApp, "rejected")}
                  disabled={busyId === decisionApp.id}
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  Mark Rejected (at current round)
                </button>
              </div>
              <div className="mt-4 flex justify-end">
                <button
                  data-viewport-close
                  type="button"
                  onClick={() => setDecisionOpen(false)}
                  className="rounded-xl border border-gray-200 px-3 py-2 text-sm"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
        </ViewportPortal>
      ) : null}

      <DragDropContext onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        {/* touch-pan-y: reduce browser stealing horizontal drags as scroll on wide overflow-x boards */}
        <div
          className={[
            "overflow-x-auto overflow-y-visible rounded-2xl border border-gray-200 bg-white p-4 shadow-sm touch-pan-y dark:border-slate-700 dark:bg-slate-950/40",
            "max-md:snap-x max-md:snap-mandatory",
            isRefreshing ? "opacity-[0.97]" : "",
          ].join(" ")}
        >
        <div className={["grid grid-cols-1 md:grid-cols-3 items-stretch", boardMinWidth, columnGap].join(" ")}>
          {STAGES.map((stage) => (
            <div
              key={stage}
              className={[
                "rounded-2xl border border-slate-200 bg-white h-full flex flex-col max-md:snap-start max-md:min-h-[min(420px,70vh)] dark:border-slate-700 dark:bg-slate-900/50",
                columnPad,
                stage === "Applied"
                  ? "md:col-start-1 md:row-start-1"
                  : stage === "Screening"
                    ? "md:col-start-2 md:row-start-1"
                    : stage === "Screening Failed"
                      ? "md:col-start-1 md:row-start-2"
                    : stage === "Interview"
                      ? "md:col-start-3 md:row-start-1"
                      : stage === "Selected"
                        ? "md:col-start-2 md:row-start-2"
                        : "md:col-start-3 md:row-start-2",
              ].join(" ")}
            >
              {typeof wipEffective[stage] === "number" && grouped[stage].length > (wipEffective[stage] as number) ? (
                <div className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700">
                  Over WIP limit ({grouped[stage].length}/{wipEffective[stage]})
                </div>
              ) : null}
              <div className={["sticky top-0 z-10 rounded-xl p-3", stageStyles[stage].headerBg].join(" ")}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900">{stage}</div>
                    <div className="mt-0.5 text-[11px] font-medium text-slate-600/90 leading-snug">{STAGE_HINTS[stage]}</div>
                  </div>
                  <div
                    className={[
                      "text-xs font-semibold px-2 py-1 rounded-full shrink-0",
                      stageStyles[stage].badgeBg,
                      stageStyles[stage].badgeText,
                    ].join(" ")}
                  >
                    {grouped[stage].length}
                  </div>
                </div>
              </div>

              {/* ignoreContainerClipping: required for cross-column drops when lists use overflow scroll (library default clips drag to one column) */}
              <Droppable droppableId={stage} ignoreContainerClipping>
                {(provided) => (
                  <div
                    ref={provided.innerRef}
                    {...provided.droppableProps}
                    className={[
                      "mt-3 min-h-[180px] max-h-[58vh] flex-1 overflow-y-auto overscroll-y-contain pr-1 touch-pan-y",
                      cardGap,
                    ].join(" ")}
                  >
                    {grouped[stage].map((a, index) => (
                      <Draggable draggableId={`app-${a.id}`} index={index} key={a.id} isDragDisabled={dndDisabled}>
                        {(draggableProvided, draggableSnapshot) => (
                          <div
                            ref={draggableProvided.innerRef}
                            {...draggableProvided.draggableProps}
                            {...draggableProvided.dragHandleProps}
                            className={[
                              "bg-white shadow-sm rounded-xl border border-slate-200 transition-all duration-200 hover:shadow-md dark:border-slate-600 dark:bg-slate-900/70 dark:hover:border-slate-500",
                              dndDisabled ? "" : "cursor-grab active:cursor-grabbing",
                              cardPad,
                              draggableSnapshot.isDragging
                                ? "ring-2 ring-blue-500 shadow-lg dark:ring-blue-400"
                                : "",
                              isStaleCard(a) ? "ring-1 ring-amber-400/90 dark:ring-amber-600/80" : "",
                            ].join(" ")}
                            style={draggableProvided.draggableProps.style}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                {bulkSelectMode ? (
                                  <input
                                    type="checkbox"
                                    className="mt-1.5 h-4 w-4 shrink-0 rounded border-slate-300 dark:border-slate-600"
                                    checked={Boolean(selectedApplicationIds?.has(a.id))}
                                    onChange={() => onToggleApplicationSelected?.(a.id)}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onMouseDown={(e) => e.stopPropagation()}
                                    aria-label={`Select ${a.candidate_full_name}`}
                                  />
                                ) : (
                                  <span
                                    className="mt-1.5 select-none text-slate-400 dark:text-slate-500"
                                    aria-hidden
                                    title="Drag card from anywhere, or use actions below"
                                  >
                                    ⋮⋮
                                  </span>
                                )}
                                <div className="min-w-0 flex-1">
                                  <div className={cardTitleClass}>
                                    <Link
                                      href={`/candidates/${a.candidate_id}?application=${a.id}`}
                                      className="text-inherit text-slate-900 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 rounded dark:text-slate-100 dark:ring-offset-slate-900"
                                      title={a.candidate_full_name}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {a.candidate_full_name}
                                    </Link>
                                  </div>
                                  {INTELLIGENCE_V3_ENABLED && Number.isFinite(riskByApplicationId[a.id]) ? (
                                    <div className="mt-1">
                                      <span
                                        className={[
                                          "inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                          (riskByApplicationId[a.id] ?? 0) >= 75
                                            ? "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
                                            : (riskByApplicationId[a.id] ?? 0) >= 45
                                              ? "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                                              : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
                                        ].join(" ")}
                                        title="Application risk score"
                                      >
                                        Risk {(riskByApplicationId[a.id] ?? 0)}%
                                      </span>
                                    </div>
                                  ) : null}
                                  <div className={`${cardSubClass} text-slate-800 dark:text-slate-200`} title={a.job_title}>
                                    {a.job_title}
                                  </div>
                                  {a.job_company ? (
                                    <div
                                      className={`${cardSubClass} text-slate-500 dark:text-slate-500`}
                                      title={a.job_company}
                                    >
                                      {a.job_company}
                                    </div>
                                  ) : null}

                                  {a.stage === "Interview" ? (
                                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                      <InterviewSubstateBadge
                                        flow={interviewWorkflow(a)}
                                        substatus={a.interview_substatus ?? undefined}
                                      />
                                      {typeof a.interview_round_total === "number" && a.interview_round_total > 0 ? (
                                        <RoundIndexStepper
                                          currentOrder={a.current_interview_round_order ?? 1}
                                          total={a.interview_round_total}
                                        />
                                      ) : null}
                                      {formatCardDateTime(a.interview_datetime) ? (
                                        <span
                                          className="inline-flex max-w-[140px] truncate rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                                          title={a.interview_datetime || ""}
                                        >
                                          {formatCardDateTime(a.interview_datetime)}
                                        </span>
                                      ) : null}
                                      {a.meet_link ? (
                                        <a
                                          href={a.meet_link}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700"
                                          onClick={(e) => e.stopPropagation()}
                                          onPointerDown={(e) => e.stopPropagation()}
                                        >
                                          Join Meet
                                        </a>
                                      ) : a.calendar_sync_status === "google_not_connected" ? (
                                        <span className="inline-flex rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                                          Google not connected
                                        </span>
                                      ) : a.calendar_sync_status === "calendar_sync_failed" ? (
                                        <span className="inline-flex rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                                          Meet sync failed
                                        </span>
                                      ) : null}
                                    </div>
                                  ) : a.stage === "Rejected" && a.rejected_in_round_order ? (
                                    <div className="mt-2 text-[11px] font-medium text-rose-700 dark:text-rose-400">
                                      Rejected in round {a.rejected_in_round_order}
                                    </div>
                                  ) : a.stage === "Selected" && a.selected_after_rounds ? (
                                    <div className="mt-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                      Selected after {a.selected_after_rounds} rounds
                                    </div>
                                  ) : a.stage === "Screening" || a.stage === "Screening Failed" ? (
                                    <div className="mt-2 text-[11px] text-slate-600 dark:text-slate-400">
                                      {(() => {
                                        const s = screeningByApplication[a.id];
                                        if (!s) return "Screening: pending";
                                        const score = s.score == null ? "" : ` · ${s.score}/100`;
                                        return `Test ${s.status}${score}`;
                                      })()}
                                    </div>
                                  ) : null}

                                  {a.stage === "Selected" && a.onboarding_status ? (
                                    <div className="mt-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                                      Onboarding: {a.onboarding_status.replace(/_/g, " ")}
                                    </div>
                                  ) : null}
                                  {a.stage === "Interview" && Array.isArray(a.interview_round_history) && a.interview_round_history.length > 0 ? (
                                    <div
                                      className="mt-1.5 flex flex-wrap items-center gap-0.5 text-[10px] text-slate-500 dark:text-slate-400"
                                      title={a.interview_round_history
                                        .slice(-5)
                                        .map((h) => h.new_round_label || `R${h.new_round_order}`)
                                        .join(" → ")}
                                    >
                                      <span className="font-medium text-slate-600 dark:text-slate-300">Trail:</span>
                                      {a.interview_round_history.slice(-5).map((h, i) => (
                                        <span key={`${String(h.created_at)}-${i}`} className="inline-flex items-center gap-0.5">
                                          {i > 0 ? <span className="text-slate-400">→</span> : null}
                                          <span>{h.new_round_label?.trim() || `R${h.new_round_order ?? ""}`}</span>
                                        </span>
                                      ))}
                                    </div>
                                  ) : null}

                                  {a.stage === "Interview" ? (
                                    <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] font-medium">
                                      <Link
                                        href="/interviews"
                                        className="text-sky-700 hover:underline dark:text-sky-400"
                                        onClick={(e) => e.stopPropagation()}
                                        onPointerDown={(e) => e.stopPropagation()}
                                      >
                                        Calendar
                                      </Link>
                                      <Link
                                        href={`/pipeline?stage=Interview&application=${a.id}`}
                                        className="text-sky-700 hover:underline dark:text-sky-400"
                                        onClick={(e) => e.stopPropagation()}
                                        onPointerDown={(e) => e.stopPropagation()}
                                      >
                                        Focus
                                      </Link>
                                    </div>
                                  ) : null}

                                  <div
                                    className="mt-2 truncate text-[10px] text-slate-500 dark:text-slate-500"
                                    title={
                                      a.assigned_recruiter_name
                                        ? `${a.assigned_recruiter_name}${currentUserId != null && a.assigned_recruiter_user_id === currentUserId ? " (you)" : ""}`
                                        : a.assigned_recruiter_user_id
                                          ? `User #${a.assigned_recruiter_user_id}`
                                          : "Unassigned"
                                    }
                                  >
                                    <span className="text-slate-400 dark:text-slate-500">Owner</span>{" "}
                                    {a.assigned_recruiter_name ||
                                      (a.assigned_recruiter_user_id != null ? `User #${a.assigned_recruiter_user_id}` : "—")}
                                    {currentUserId != null && a.assigned_recruiter_user_id === currentUserId ? (
                                      <span className="ml-1 rounded bg-blue-100 px-1 py-0.5 text-[9px] font-semibold text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
                                        You
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                              <div
                                className="shrink-0 pt-0.5"
                                onMouseDown={stopDragMouseDown}
                                onTouchStart={stopDragMouseDown}
                                onPointerDown={stopDragMouseDown}
                              >
                                {!canManage ? (
                                  <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500">View only</span>
                                ) : (
                                  <div className={busyId === a.id ? "pointer-events-none opacity-50" : ""}>
                                    <RowActionsMenu
                                      ariaLabel={`Actions for ${a.candidate_full_name}`}
                                      items={buildCardActionItems(a, stage)}
                                    />
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </Draggable>
                    ))}

                    {grouped[stage].length === 0 && (
                      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/80 p-5 text-center dark:border-slate-600 dark:bg-slate-800/40">
                        <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">{STAGE_EMPTY_COPY[stage].title}</div>
                        <div className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{STAGE_EMPTY_COPY[stage].hint}</div>
                      </div>
                    )}

                    {provided.placeholder}
                  </div>
                )}
              </Droppable>
            </div>
          ))}
        </div>
        </div>
      </DragDropContext>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-sm text-slate-600">
        <p className="max-w-3xl">
          <span className="font-semibold text-slate-800">Drag &amp; drop:</span> drag the <strong>card</strong> (not only the grip) to move across
          stages or reorder in a column. Stage changes save to the server; column order is local until refresh. Use the row ⋮ menu for scheduling and
          decisions without starting a drag.
        </p>
      </div>
    </div>
  );
}
