"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import dynamic from "next/dynamic";
import Link from "next/link";
import useSWR from "swr";
import { Calendar as CalendarIcon, Copy, Download, EyeOff, Lock, SlidersHorizontal, Trash2, UserX, Video, XCircle } from "lucide-react";
import { useListSearchParam } from "@/lib/useListSearchParam";
import { INTERVIEWS_LIST_KEY, INTERVIEW_PRESETS, interviewMatchesPreset, type InterviewPreset } from "@/lib/interviewWorklist";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
import { csvSafeCell, sanitizeHttpUrl } from "@/lib/security";
import { ATS_TIMEZONE_LABEL, kolkataLocalToUtcIso } from "@/lib/timezones";
import { useDensity } from "@/lib/useDensity";
import { useAuthSession } from "@/lib/useAuthSession";
import DensityToggle from "@/components/ui/DensityToggle";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import NextBestActionStrip from "@/components/enterprise/NextBestActionStrip";
import RowActionsMenu from "@/components/enterprise/RowActionsMenu";
import FilterDrawer from "@/components/enterprise/FilterDrawer";
import Toast from "@/components/Toast";
import { DatePicker } from "@/components/ui/DateTimeFields";
import {
  formatDateTime,
  formatTime,
  getCalendarSyncBadge,
  getInterviewOutcome,
  getSlaBadge,
  type ApplicationRow,
  type CalendarStatusResponse,
  type CandidatePacketResponse,
  type ChecklistResponse,
  type InterviewAlert,
  type JobOption,
} from "@/components/interviews/interviewTypes";

const InterviewsCalendarView = dynamic(() => import("@/components/interviews/InterviewsCalendarView"), {
  ssr: false,
  loading: () => (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-6 text-sm text-slate-500 shadow-sm">
      Loading calendar view…
    </div>
  ),
});

const InterviewDetailsModal = dynamic(() => import("@/components/interviews/InterviewDetailsModal"), {
  ssr: false,
});

const InterviewRescheduleModal = dynamic(() => import("@/components/interviews/InterviewRescheduleModal"), {
  ssr: false,
});

const INTERVIEW_ALERTS_KEY = "/api/interviews/alerts";

type CalendarViewMode = "day" | "week" | "month";

export default function InterviewsPage() {
  return (
    <Suspense fallback={<p role="status">Loading interviews…</p>}>
      <InterviewWorkspace />
    </Suspense>
  );
}

function InterviewWorkspace() {
  const { density, setDensity } = useDensity("ats:interviews-density", "compact");
  const { data: session } = useAuthSession();
  const currentUserId = session?.user?.id != null ? Number(session.user.id) : null;
  const canManage = session?.permissions?.["pipeline.manage"] === true;
  const canPipeline = session?.permissions?.["pipeline.view"] !== false;

  const [activeOnly, setActiveOnly] = useState(false);
  const [myQueue, setMyQueue] = useState(false);
  const listKey = canPipeline ? `${INTERVIEWS_LIST_KEY}${activeOnly ? "&active_only=1" : ""}` : null;

  const {
    data: rows = [],
    error: interviewsFetchError,
    isLoading: interviewsLoading,
    mutate: mutateInterviews,
  } = useSWR<ApplicationRow[]>(listKey, dashboardFetcher, {
    refreshInterval: 60_000,
  });
  const {
    data: alertsData,
    error: alertsFetchError,
    mutate: mutateAlerts,
  } = useSWR<{ alerts: InterviewAlert[] }>(canPipeline ? INTERVIEW_ALERTS_KEY : null, dashboardFetcher, {
    refreshInterval: 60_000,
  });
  const { data: jobsForFilter = [] } = useSWR<JobOption[]>(canPipeline ? "/api/jobs" : null, dashboardFetcher);
  const { data: slaData } = useSWR<{ interview_stale_hours_threshold?: number }>(
    canPipeline ? "/api/dashboard/sla" : null,
    dashboardFetcher,
    { refreshInterval: 300_000 },
  );
  const overdueHoursThreshold = slaData?.interview_stale_hours_threshold ?? 2;

  const alerts = useMemo(() => alertsData?.alerts ?? [], [alertsData]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; variant: "success" | "error" } | null>(null);
  const [filterDrawer, setFilterDrawer] = useState(false);
  const [drawerJobId, setDrawerJobId] = useState("");
  const [drawerDateFrom, setDrawerDateFrom] = useState("");
  const [drawerDateTo, setDrawerDateTo] = useState("");
  const [drawerSchedule, setDrawerSchedule] = useState<"all" | "scheduled" | "unscheduled">("all");
  const [drawerOverdueOnly, setDrawerOverdueOnly] = useState(false);
  const [view, setView] = useState<"table" | "calendar">("table");
  const [calendarView, setCalendarView] = useState<CalendarViewMode>("week");
  const [calendarDate, setCalendarDate] = useState<Date>(() => new Date());

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedInterview, setSelectedInterview] = useState<ApplicationRow | null>(null);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<number | null>(null);

  const [searchQ, setSearchQ] = useState("");
  const [debouncedSearchQ, setDebouncedSearchQ] = useState("");
  const [sortBy, setSortBy] = useState<"latest" | "oldest" | "upcoming" | "candidate" | "job">("latest");
  const [tableViewPreset, setTableViewPreset] = useListSearchParam<InterviewPreset>("preset", "all", INTERVIEW_PRESETS);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkReason, setBulkReason] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [packetLoading, setPacketLoading] = useState(false);
  const [packet, setPacket] = useState<CandidatePacketResponse | null>(null);
  const [checklist, setChecklist] = useState<ChecklistResponse["checklist"]>([]);
  const [showColumnsMenu, setShowColumnsMenu] = useState(false);
  const columnsMenuRef = useRef<HTMLDivElement>(null);
  const [calendarStatus, setCalendarStatus] = useState<CalendarStatusResponse | null>(null);
  const [columns, setColumns] = useState({
    candidate: true,
    jobTitle: true,
    company: true,
    scheduled: true,
    sync: true,
    dateTime: true,
    actions: true,
  });

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearchQ(searchQ.trim()), 280);
    return () => window.clearTimeout(t);
  }, [searchQ]);

  useEffect(() => {
    if (!showColumnsMenu) return;
    function onDocClick(e: MouseEvent) {
      if (!columnsMenuRef.current?.contains(e.target as Node)) {
        setShowColumnsMenu(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setShowColumnsMenu(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showColumnsMenu]);

  useEffect(() => {
    let alive = true;
    apiFetchJson<CalendarStatusResponse>("/api/settings/calendar")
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

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("ats:interviews-columns");
      if (!raw) return;
      const parsed = JSON.parse(raw);
      setColumns((prev) => ({ ...prev, ...parsed }));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("ats:interviews-columns", JSON.stringify(columns));
    } catch {
      // ignore
    }
  }, [columns]);

  const showPermissionToast = useCallback((err: unknown) => {
    const status = err instanceof ApiError ? err.status : (err as { status?: number })?.status;
    const msg = err instanceof ApiError ? err.message : (err as Error)?.message || "Request failed";
    if (status === 403) {
      setToast({
        message: `${msg} You may need pipeline.manage or edit access for this job.`,
        variant: "error",
      });
    }
  }, []);

  const showSuccessToast = useCallback((message: string) => {
    setToast({ message, variant: "success" });
  }, []);

  const ongoingAlerts = useMemo(() => alerts.filter((a) => a.type === "ongoing"), [alerts]);
  const upcomingAlerts = useMemo(() => alerts.filter((a) => a.type === "upcoming"), [alerts]);

  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      if (sortBy === "candidate") {
        return (a.candidate_full_name || "").localeCompare(b.candidate_full_name || "");
      }
      if (sortBy === "job") {
        return (a.job_title || "").localeCompare(b.job_title || "");
      }
      const ta = a.interview_datetime ? new Date(a.interview_datetime).getTime() : NaN;
      const tb = b.interview_datetime ? new Date(b.interview_datetime).getTime() : NaN;
      const aValid = Number.isFinite(ta);
      const bValid = Number.isFinite(tb);
      if (aValid && !bValid) return -1;
      if (!aValid && bValid) return 1;
      if (!aValid && !bValid) return b.id - a.id;
      if (sortBy === "oldest") return ta - tb;
      if (sortBy === "upcoming") {
        const aFuture = ta >= nowTick;
        const bFuture = tb >= nowTick;
        if (aFuture && !bFuture) return -1;
        if (!aFuture && bFuture) return 1;
        return aFuture ? ta - tb : tb - ta;
      }
      // default: latest first
      return tb - ta;
    });
    return copy;
  }, [rows, sortBy, nowTick]);

  const tableRows = useMemo(
    () => sorted.filter((row) => interviewMatchesPreset(row, tableViewPreset, nowTick)),
    [sorted, tableViewPreset, nowTick],
  );

  const drawerFilteredRows = useMemo(() => {
    let list = tableRows;
    if (myQueue && currentUserId != null) {
      list = list.filter((r) => r.assigned_recruiter_user_id === currentUserId);
    }
    const jobIdN = drawerJobId ? Number(drawerJobId) : NaN;
    if (Number.isFinite(jobIdN) && jobIdN > 0) {
      list = list.filter((r) => r.job_id === jobIdN);
    }
    if (drawerSchedule === "scheduled") {
      list = list.filter((r) => Boolean(r.interview_scheduled && r.interview_datetime));
    } else if (drawerSchedule === "unscheduled") {
      list = list.filter((r) => !r.interview_scheduled || !r.interview_datetime);
    }
    if (drawerDateFrom) {
      const startIso = kolkataLocalToUtcIso(drawerDateFrom, "00:00");
      const startMs = startIso ? Date.parse(startIso) : NaN;
      if (Number.isFinite(startMs)) {
        list = list.filter((r) => {
          if (!r.interview_datetime) return false;
          const t = Date.parse(r.interview_datetime);
          return Number.isFinite(t) && t >= startMs;
        });
      }
    }
    if (drawerDateTo) {
      const endIso = kolkataLocalToUtcIso(drawerDateTo, "23:59");
      const endMs = endIso ? Date.parse(endIso) + 59_999 : NaN;
      if (Number.isFinite(endMs)) {
        list = list.filter((r) => {
          if (!r.interview_datetime) return false;
          const t = Date.parse(r.interview_datetime);
          return Number.isFinite(t) && t <= endMs;
        });
      }
    }
    if (drawerOverdueOnly) {
      list = list.filter((r) => interviewMatchesPreset(r, "overdue", nowTick));
    }
    return list;
  }, [tableRows, myQueue, currentUserId, drawerJobId, drawerSchedule, drawerDateFrom, drawerDateTo, drawerOverdueOnly, nowTick]);

  const filteredTableRows = useMemo(() => {
    const q = debouncedSearchQ.toLowerCase();
    if (!q) return drawerFilteredRows;
    return drawerFilteredRows.filter((r) =>
      [r.candidate_full_name, r.job_title, r.job_company || ""].join(" ").toLowerCase().includes(q),
    );
  }, [drawerFilteredRows, debouncedSearchQ]);

  const selectableRows = useMemo(
    () => filteredTableRows.filter((r) => canManage && r.can_edit !== false && r.stage === "Interview"),
    [filteredTableRows, canManage],
  );

  const rowPadClass =
    density === "comfortable" ? "px-4 py-4" : density === "compact" ? "px-4 py-3" : "px-4 py-2";

  const kpis = useMemo(() => {
    const count = (preset: InterviewPreset) => rows.filter((row) => interviewMatchesPreset(row, preset, nowTick)).length;
    return [
      { key: "all" as const, label: "Total", value: rows.length },
      { key: "scheduled" as const, label: "Scheduled", value: count("scheduled") },
      { key: "upcoming" as const, label: "Upcoming (1h)", value: count("upcoming") },
      { key: "today" as const, label: "Today", value: count("today") },
      { key: "this_week" as const, label: "This Week", value: count("this_week") },
      { key: "overdue" as const, label: "Overdue", value: count("overdue") },
      { key: "completed" as const, label: "Follow-up", value: count("completed") },
      { key: "no_show" as const, label: "No Show", value: count("no_show") },
    ];
  }, [rows, nowTick]);

  const events = useMemo(
    () =>
      filteredTableRows
        .filter((r) => interviewMatchesPreset(r, "scheduled", nowTick))
        .map((r) => {
          const start = new Date(r.interview_datetime as string);
          const mins = [15, 30, 45, 60].includes(Number(r.interview_duration_minutes))
            ? Number(r.interview_duration_minutes)
            : 60;
          const end = new Date(start.getTime() + mins * 60 * 1000);
          return {
            title: `${r.candidate_full_name} — ${r.job_title}`,
            start,
            end,
            allDay: false,
            resource: r,
          };
        }),
    [filteredTableRows, nowTick],
  );

  function exportCsv() {
    const headers: string[] = [];
    if (columns.candidate) headers.push("Candidate");
    if (columns.jobTitle) headers.push("Job Title");
    if (columns.company) headers.push("Company");
    if (columns.scheduled) headers.push("Interview Status");
    if (columns.sync) headers.push("Calendar Sync");
    if (columns.dateTime) headers.push("Interview DateTime");
    const lines = [headers.join(",")];
    for (const r of filteredTableRows) {
      const row: string[] = [];
      if (columns.candidate) row.push(r.candidate_full_name || "");
      if (columns.jobTitle) row.push(r.job_title || "");
      if (columns.company) row.push(r.job_company || "");
      if (columns.scheduled) row.push(getInterviewOutcome(r).label);
      if (columns.sync) row.push(getCalendarSyncBadge(r).label);
      if (columns.dateTime) row.push(formatDateTime(r.interview_datetime));
      lines.push(row.map((x) => csvSafeCell(x)).join(","));
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `interviews-export-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function fetchPacketData(app: ApplicationRow) {
    if (!app.id) return;
    setPacketLoading(true);
    setPacket(null);
    setChecklist([]);
    try {
      if (app.candidate_id) {
        try {
          const candidate = await apiFetchJson<CandidatePacketResponse>(`/api/candidates/${app.candidate_id}`);
          setPacket(candidate);
        } catch {
          // keep drawer functional without candidate profile permission
        }
      }
      try {
        const checklistData = await apiFetchJson<ChecklistResponse>(`/api/applications/${app.id}/interview-checklist`);
        setChecklist(checklistData.checklist || []);
      } catch {
        setChecklist([]);
      }
    } finally {
      setPacketLoading(false);
    }
  }

  async function updateInterviewInState(updated: ApplicationRow) {
    await mutateInterviews(
      (prev) => (prev ?? []).map((r) => (r.id === updated.id ? { ...r, ...updated } : r)),
      { revalidate: false },
    );
    setSelectedInterview((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
  }

  function openDetailsFor(app: ApplicationRow) {
    setSelectedInterview(app);
    setCancelReason(app.interview_cancel_reason || "");
    setDetailsOpen(true);
    setError(null);
    void fetchPacketData(app);
  }

  function openRescheduleFor(app: ApplicationRow) {
    if (!canManage || app.can_edit === false) return;
    setSelectedInterview(app);
    setDetailsOpen(false);
    setError(null);
    setRescheduleOpen(true);
  }

  async function removeFromInterviewsBoardEntry(app: ApplicationRow) {
    if (app.stage !== "Interview" || !canManage || app.can_edit === false) return;
    const ok = await appConfirm(
      "Remove this interview entry? The candidate will move back to Applied on the pipeline, and all interview scheduling and round progress for this application will be cleared.",
      { title: "Remove interview", confirmLabel: "Remove", destructive: true }
    );
    if (!ok) return;
    setError(null);
    setActionBusyId(app.id);
    try {
      await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: app.id, remove_from_interviews_board: true }),
      });
      await mutateInterviews((prev) => (prev ?? []).filter((r) => r.id !== app.id), { revalidate: true });
      setDetailsOpen(false);
      setSelectedInterview(null);
      setSelectedIds((prev) => prev.filter((x) => x !== app.id));
      showSuccessToast("Interview entry removed. Candidate is back on Applied.");
      void mutateAlerts();
    } catch (err: unknown) {
      showPermissionToast(err);
      setError(err instanceof Error ? err.message : "Failed to remove interview entry");
    } finally {
      setActionBusyId(null);
    }
  }

  async function cancelInterview(app: ApplicationRow, reasonOverride?: string) {
    if (!canManage || app.can_edit === false) return;
    setError(null);
    setActionBusyId(app.id);
    try {
      const reasonText = (reasonOverride !== undefined ? reasonOverride : cancelReason).trim() || "Cancelled by recruiter";
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: app.id,
          interview_scheduled: false,
          interview_cancel_reason: reasonText,
          interview_no_show: false,
          interview_substatus: "cancelled",
        }),
      });
      await updateInterviewInState(updated);
      setDetailsOpen(false);
      setRescheduleOpen(false);
      setCancelReason("");
      showSuccessToast("Interview cancelled.");
      void mutateAlerts();
    } catch (err: unknown) {
      showPermissionToast(err);
      setError(err instanceof Error ? err.message : "Failed to cancel interview");
    } finally {
      setActionBusyId(null);
    }
  }

  async function markNoShow(app: ApplicationRow) {
    if (!canManage || app.can_edit === false) return;
    setError(null);
    setActionBusyId(app.id);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: app.id,
          stage: "Interview",
          interview_scheduled: false,
          interview_no_show: true,
          interview_substatus: "no_show",
        }),
      });
      await updateInterviewInState(updated);
      setDetailsOpen(false);
      showSuccessToast("Marked as no-show.");
      void mutateAlerts();
    } catch (err: unknown) {
      showPermissionToast(err);
      setError(err instanceof Error ? err.message : "Failed to mark no-show");
    } finally {
      setActionBusyId(null);
    }
  }

  async function markCompleted(app: ApplicationRow) {
    if (!canManage || app.can_edit === false) return;
    setError(null);
    setActionBusyId(app.id);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: app.id,
          stage: "Interview",
          interview_scheduled: false,
          interview_no_show: false,
          interview_substatus: "completed_followup",
        }),
      });
      await updateInterviewInState(updated);
      setDetailsOpen(false);
      showSuccessToast("Interview marked completed. Follow-up is pending.");
      void mutateAlerts();
    } catch (err: unknown) {
      showPermissionToast(err);
      setError(err instanceof Error ? err.message : "Failed to mark interview completed");
    } finally {
      setActionBusyId(null);
    }
  }

  async function copyMeetLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      showSuccessToast("Google Meet link copied.");
    } catch {
      setToast({ message: "Could not copy link automatically.", variant: "error" });
    }
  }

  async function runBulkAction(kind: "cancel" | "no_show" | "complete") {
    if (selectedIds.length === 0 || bulkBusy || !canManage) return;
    const actionLabel =
      kind === "cancel" ? "cancel" : kind === "no_show" ? "mark as no-show" : "mark as completed";
    if (!(await appConfirm(`Are you sure you want to ${actionLabel} ${selectedIds.length} selected interview(s)?`, { confirmLabel: "Confirm", destructive: kind === "cancel" }))) {
      return;
    }
    setBulkBusy(true);
    setError(null);
    let bulkCount = 0;
    let skippedCount = 0;
    try {
      for (const id of selectedIds) {
        const row = rows.find((item) => item.id === id);
        if (!row || row.stage !== "Interview" || row.can_edit === false) {
          skippedCount += 1;
          continue;
        }
        bulkCount += 1;
        const payload: Record<string, unknown> = { id };
        if (kind === "cancel") {
          payload.interview_scheduled = false;
          payload.interview_cancel_reason = bulkReason.trim() || "Bulk cancel by recruiter";
          payload.interview_no_show = false;
          payload.interview_substatus = "cancelled";
        } else if (kind === "no_show") {
          payload.stage = "Interview";
          payload.interview_scheduled = false;
          payload.interview_no_show = true;
          payload.interview_substatus = "no_show";
        } else {
          payload.stage = "Interview";
          payload.interview_scheduled = false;
          payload.interview_no_show = false;
          payload.interview_substatus = "completed_followup";
        }
        const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        await updateInterviewInState(updated);
      }
      setSelectedIds([]);
      setBulkReason("");
      const skippedNote = skippedCount > 0 ? ` (${skippedCount} skipped)` : "";
      const msg =
        kind === "cancel"
          ? `Bulk cancel applied to ${bulkCount} interview(s)${skippedNote}.`
          : kind === "no_show"
            ? `Marked ${bulkCount} interview(s) as no-show${skippedNote}.`
            : `Marked ${bulkCount} interview(s) completed for follow-up${skippedNote}.`;
      showSuccessToast(msg);
      void mutateAlerts();
    } catch (err: unknown) {
      showPermissionToast(err);
      setError(err instanceof Error ? err.message : "Failed bulk update");
      await mutateInterviews(undefined, { revalidate: true });
    } finally {
      setBulkBusy(false);
    }
  }

  const listLoadError = interviewsFetchError ? (interviewsFetchError as Error).message : null;
  const showInitialSkeleton = canPipeline && interviewsLoading && rows.length === 0;
  const presetButtons: Array<{ key: InterviewPreset; label: string }> = [
    { key: "all", label: "All" },
    { key: "scheduled", label: "Scheduled" },
    { key: "upcoming", label: "Upcoming 1h" },
    { key: "today", label: "Today" },
    { key: "this_week", label: "This Week" },
    { key: "overdue", label: "Overdue" },
    { key: "completed", label: "Completed / Follow-up" },
    { key: "no_show", label: "No show" },
    { key: "rejected", label: "Rejected" },
  ];

  return (
    <AccessGate permissionKey="interviews.view">
      {toast ? <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} autoHideMs={4000} /> : null}
      <FilterDrawer
        open={filterDrawer}
        onClose={() => setFilterDrawer(false)}
        title="Interview filters"
        onApply={() => setFilterDrawer(false)}
        onReset={() => {
          setDrawerJobId("");
          setDrawerDateFrom("");
          setDrawerDateTo("");
          setDrawerSchedule("all");
          setDrawerOverdueOnly(false);
          setMyQueue(false);
          setActiveOnly(false);
          setFilterDrawer(false);
        }}
      >
        <div className="space-y-4 text-sm">
          <div>
            <label htmlFor="filter-job" className="mb-1 block font-medium text-slate-700">Job</label>
            <select
              id="filter-job"
              className="w-full rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
              value={drawerJobId}
              onChange={(e) => setDrawerJobId(e.target.value)}
            >
              <option value="">All jobs</option>
              {jobsForFilter.map((j) => (
                <option key={j.id} value={String(j.id)}>
                  {j.title}
                  {j.company ? ` — ${j.company}` : ""}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="filter-schedule" className="mb-1 block font-medium text-slate-700">Schedule status</label>
            <select
              id="filter-schedule"
              className="w-full rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
              value={drawerSchedule}
              onChange={(e) => setDrawerSchedule(e.target.value as typeof drawerSchedule)}
            >
              <option value="all">All</option>
              <option value="scheduled">Scheduled (with slot)</option>
              <option value="unscheduled">Not scheduled / no slot</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block font-medium text-slate-700">From date (IST)</label>
              <DatePicker value={drawerDateFrom} onChange={setDrawerDateFrom} aria-label="Interview filter start date" />
            </div>
            <div>
              <label className="mb-1 block font-medium text-slate-700">To date (IST)</label>
              <DatePicker value={drawerDateTo} onChange={setDrawerDateTo} min={drawerDateFrom} aria-label="Interview filter end date" />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={drawerOverdueOnly} onChange={(e) => setDrawerOverdueOnly(e.target.checked)} />
            <span className="text-slate-700">Overdue only (past slot, still marked scheduled)</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={myQueue} onChange={(e) => setMyQueue(e.target.checked)} />
            <span className="text-slate-700">My assigned interviews only</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
            <span className="text-slate-700">Active jobs only</span>
          </label>
        </div>
      </FilterDrawer>

      <ModulePageFrame
        title="Interviews"
        subtitle={`Schedules and feedback · Forms and table in ${ATS_TIMEZONE_LABEL} · Calendar in device time · ${calendarStatus?.shared_google?.connected ? "Shared Google Calendar connected" : calendarStatus ? "Shared Google Calendar disconnected" : "Calendar connection status unavailable"}`}
        metrics={
          !canPipeline ? (
            <span className="text-amber-700">Pipeline view permission required to list interviews</span>
          ) : listLoadError ? (
            <span className="text-red-600">{listLoadError}</span>
          ) : interviewsLoading && rows.length === 0 ? (
            <span className="text-slate-500">Loading interview queue…</span>
          ) : (
            <span>
              <span className="font-semibold text-slate-800">{filteredTableRows.length}</span>{" "}
              {filteredTableRows.length === 1 ? "interview" : "interviews"} in this view
            </span>
          )
        }
        banner={
          alertsFetchError ? (
            <div className="flex flex-col gap-2 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
              <span>
                Live alerts could not be loaded:{" "}
                <span className="font-medium">{(alertsFetchError as Error).message || "Unknown error"}</span>. The interview list is still available.
              </span>
              <button type="button" className={UI.secondaryButton + " shrink-0 py-1.5 text-xs"} onClick={() => void mutateAlerts()}>
                Retry alerts
              </button>
            </div>
          ) : null
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/pipeline?stage=Interview" className={UI.secondaryButton + " inline-flex items-center gap-1 py-2 text-xs no-underline"}>
              Pipeline
            </Link>
            <button type="button" onClick={() => setFilterDrawer(true)} className={UI.secondaryButton + " py-2 text-xs"}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Filters
            </button>
            <DensityToggle density={density} onChange={setDensity} />
            <button
              type="button"
              onClick={() => {
                void mutateInterviews();
                void mutateAlerts();
              }}
              className={UI.secondaryButton + " py-2 text-xs"}
            >
              Refresh
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          {!canPipeline ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
              Your role has access to the Interviews screen, but does not include <code>pipeline.view</code>. Ask an administrator to grant pipeline read access to view scheduled interviews.
            </div>
          ) : (
            <>
              <NextBestActionStrip
                title="Next best actions"
                actions={[
                  { label: "Open interview stage board", href: "/pipeline?stage=Interview" },
                  { label: "Review candidate profile", href: "/candidates" },
                  { label: "Mark outcomes from alerts", href: "/alerts?type=interview_complete" },
                ]}
              />

              {ongoingAlerts.length > 0 ? (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-900">
                  <div className="font-semibold">Interview in progress: {ongoingAlerts[0].candidate_full_name}</div>
                </div>
              ) : null}

              {upcomingAlerts.length > 0 ? (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
                  <div className="font-semibold">{upcomingAlerts.length} interview(s) scheduled within 1 hour</div>
                  <div className="mt-1 space-y-1 text-sm">
                    {upcomingAlerts.slice(0, 3).map((a) => (
                      <div key={`upcoming-${a.id}`}>
                        - {a.candidate_full_name} · {formatTime(a.interview_datetime)} IST
                      </div>
                    ))}
                    {upcomingAlerts.length > 3 ? (
                      <div className="font-medium text-amber-800">+{upcomingAlerts.length - 3} more…</div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
                {kpis.map((card) => {
                  const isActive =
                    tableViewPreset === card.key || (card.key === "completed" && tableViewPreset === "followup");
                  return (
                    <button
                      key={card.key}
                      type="button"
                      onClick={() => setTableViewPreset(card.key)}
                      aria-pressed={isActive}
                      className={`rounded-2xl border bg-white p-3.5 text-left shadow-sm transition hover:border-[#0f766e]/50 ${
                        isActive ? "border-[#0f766e] ring-2 ring-[#0f766e]/20" : "border-[#e2e8f0]"
                      }`}
                    >
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{card.label}</div>
                      <div className="mt-1 text-2xl font-bold text-[#0d3b38]">{card.value}</div>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-sm">
                <button
                  type="button"
                  onClick={() => setView("table")}
                  className={`rounded-xl px-4 py-2 text-sm font-semibold transition ${
                    view === "table"
                      ? "bg-[#0f766e] text-white"
                      : "border border-[#e2e8f0] bg-white text-slate-700 hover:bg-[#f5f7f6]"
                  }`}
                >
                  Table View
                </button>
                <button
                  type="button"
                  onClick={() => setView("calendar")}
                  className={`rounded-xl px-4 py-2 text-sm font-semibold transition ${
                    view === "calendar"
                      ? "bg-[#0f766e] text-white"
                      : "border border-[#e2e8f0] bg-white text-slate-700 hover:bg-[#f5f7f6]"
                  }`}
                >
                  Calendar View
                </button>

                {view === "calendar" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setCalendarDate(new Date())}
                      className="rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-[#f5f7f6]"
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = new Date(calendarDate);
                        if (calendarView === "month") next.setMonth(next.getMonth() - 1);
                        else if (calendarView === "week") next.setDate(next.getDate() - 7);
                        else next.setDate(next.getDate() - 1);
                        setCalendarDate(next);
                      }}
                      className="rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-[#f5f7f6]"
                      aria-label="Previous period"
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = new Date(calendarDate);
                        if (calendarView === "month") next.setMonth(next.getMonth() + 1);
                        else if (calendarView === "week") next.setDate(next.getDate() + 7);
                        else next.setDate(next.getDate() + 1);
                        setCalendarDate(next);
                      }}
                      className="rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-[#f5f7f6]"
                      aria-label="Next period"
                    >
                      Next
                    </button>
                    <span className="px-2 text-sm font-semibold text-[#0d3b38]">
                      {calendarDate.toLocaleDateString("en-IN", {
                        month: "short",
                        year: "numeric",
                        ...(calendarView === "day" ? { day: "numeric" } : {}),
                      })}
                    </span>
                    {(["day", "week", "month"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setCalendarView(m)}
                        className={`rounded-xl px-3.5 py-2 text-sm font-semibold capitalize transition ${
                          calendarView === m
                            ? "bg-[#0f766e] text-white"
                            : "border border-[#e2e8f0] bg-white text-slate-700 hover:bg-[#f5f7f6]"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </>
                ) : (
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <input
                      value={searchQ}
                      onChange={(e) => setSearchQ(e.target.value)}
                      aria-label="Search interviews by candidate, job, or company"
                      placeholder="Search candidate, job, company..."
                      className="min-w-[210px] rounded-xl border border-[#e2e8f0] px-3 py-1.5 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                    />
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                      aria-label="Sort interviews"
                      className="rounded-xl border border-[#e2e8f0] bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                    >
                      <option value="latest">Sort: Latest first</option>
                      <option value="upcoming">Sort: Upcoming soonest</option>
                      <option value="oldest">Sort: Oldest first</option>
                      <option value="candidate">Sort: Candidate A–Z</option>
                      <option value="job">Sort: Job A–Z</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setMyQueue((p) => !p)}
                      aria-pressed={myQueue}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                        myQueue ? "bg-[#0d3b38] text-white" : "border border-[#e2e8f0] bg-white text-slate-700 hover:bg-[#f5f7f6]"
                      }`}
                    >
                      My queue
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveOnly((p) => !p)}
                      aria-pressed={activeOnly}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                        activeOnly ? "bg-[#0d3b38] text-white" : "border border-[#e2e8f0] bg-white text-slate-700 hover:bg-[#f5f7f6]"
                      }`}
                    >
                      Active jobs
                    </button>
                    <button
                      type="button"
                      onClick={exportCsv}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-[#f5f7f6]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Export
                    </button>
                    <div className="relative" ref={columnsMenuRef}>
                      <button
                        type="button"
                        aria-expanded={showColumnsMenu}
                        aria-haspopup="true"
                        onClick={() => setShowColumnsMenu((p) => !p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-[#f5f7f6]"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                        Columns
                      </button>
                      {showColumnsMenu ? (
                        <div className="absolute right-0 z-30 mt-2 w-48 rounded-xl border border-[#e2e8f0] bg-white p-2 shadow-md">
                          {(
                            [
                              ["candidate", "Candidate"],
                              ["jobTitle", "Job Title"],
                              ["company", "Company"],
                              ["scheduled", "Interview Status"],
                              ["sync", "Calendar Sync"],
                              ["dateTime", "Date Time"],
                              ["actions", "Actions"],
                            ] as const
                          ).map(([key, label]) => (
                            <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-[#f5f7f6]">
                              <input
                                type="checkbox"
                                checked={columns[key]}
                                onChange={(e) => setColumns((prev) => ({ ...prev, [key]: e.target.checked }))}
                              />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}

                {view === "table" ? (
                  <div className="flex w-full flex-wrap items-center gap-1.5 border-t border-[#e2e8f0] pt-2.5">
                    {presetButtons.map((p) => {
                      const active =
                        tableViewPreset === p.key || (p.key === "completed" && tableViewPreset === "followup");
                      return (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() => setTableViewPreset(p.key)}
                          className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                            active ? "bg-teal-50 text-[#0f766e] ring-1 ring-[#0f766e]/30" : "bg-[#f5f7f6] text-slate-700 hover:bg-slate-200/70"
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>

              {error ? (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">
                  {error}
                </div>
              ) : null}

              {view === "table" && selectedIds.length > 0 && canManage ? (
                <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[#0f766e]/30 bg-teal-50/70 p-3 shadow-sm">
                  <div className="text-xs font-semibold text-[#0d3b38]">{selectedIds.length} selected</div>
                  <input
                    value={bulkReason}
                    onChange={(e) => setBulkReason(e.target.value)}
                    aria-label="Reason for bulk cancel"
                    placeholder="Reason (for bulk cancel)"
                    className="min-w-[220px] rounded-xl border border-[#e2e8f0] bg-white px-3 py-1.5 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                  />
                  <button
                    type="button"
                    onClick={() => void runBulkAction("cancel")}
                    disabled={bulkBusy}
                    className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 disabled:opacity-50"
                  >
                    {bulkBusy ? "Working…" : "Bulk Cancel"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void runBulkAction("no_show")}
                    disabled={bulkBusy}
                    className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-700 disabled:opacity-50"
                  >
                    Mark No-show
                  </button>
                  <button
                    type="button"
                    onClick={() => void runBulkAction("complete")}
                    disabled={bulkBusy}
                    className="rounded-lg border border-[#0f766e]/30 bg-white px-3 py-1.5 text-xs font-semibold text-[#0f766e] disabled:opacity-50"
                  >
                    Mark Completed
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="ml-auto text-xs font-semibold text-slate-600 hover:text-slate-900"
                  >
                    Clear selection
                  </button>
                </div>
              ) : null}

              {listLoadError && rows.length === 0 ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50/80 p-6 text-center shadow-sm">
                  <div className="text-base font-semibold text-rose-900">Unable to load interviews</div>
                  <p className="mt-1 text-sm text-rose-800">{listLoadError}</p>
                  <button type="button" className={UI.secondaryButton + " mt-4 py-2 text-xs"} onClick={() => void mutateInterviews()}>
                    Retry
                  </button>
                </div>
              ) : showInitialSkeleton ? (
                <div className="rounded-2xl border border-[#e2e8f0] bg-white p-6 shadow-sm">
                  <div className="h-4 w-32 animate-pulse rounded bg-slate-200" />
                  <div className="mt-4 space-y-3">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />
                    ))}
                  </div>
                </div>
              ) : filteredTableRows.length === 0 && view === "table" ? (
                <div className="rounded-2xl border border-dashed border-[#e2e8f0] bg-white p-8 text-center shadow-sm">
                  <div className="text-lg font-semibold text-[#0d3b38]">
                    {rows.length === 0 ? "No interviews" : "No rows match filters"}
                  </div>
                  <div className="mt-1 text-sm text-slate-600">
                    {rows.length === 0
                      ? "Move candidates to the Interview stage on the Pipeline board to see them here."
                      : "Adjust presets, drawer filters, or search to see more rows."}
                  </div>
                </div>
              ) : view === "table" ? (
                <div className="max-h-[min(70vh,38rem)] overflow-x-auto overflow-y-auto rounded-2xl border border-[#e2e8f0] bg-white shadow-sm">
                  <table className="min-w-[1140px] divide-y divide-[#e2e8f0] lg:min-w-full">
                    <thead>
                      <tr>
                        <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5">
                          <input
                            type="checkbox"
                            aria-label="Select all editable interviews"
                            disabled={selectableRows.length === 0}
                            checked={selectableRows.length > 0 && selectedIds.length === selectableRows.length}
                            onChange={(e) => setSelectedIds(e.target.checked ? selectableRows.map((x) => x.id) : [])}
                          />
                        </th>
                        {columns.candidate ? (
                          <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Candidate
                          </th>
                        ) : null}
                        {columns.jobTitle ? (
                          <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Job Title
                          </th>
                        ) : null}
                        {columns.company ? (
                          <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Company
                          </th>
                        ) : null}
                        {columns.scheduled ? (
                          <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Status
                          </th>
                        ) : null}
                        {columns.sync ? (
                          <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Calendar
                          </th>
                        ) : null}
                        {columns.dateTime ? (
                          <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                            DateTime (IST)
                          </th>
                        ) : null}
                        <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          SLA
                        </th>
                        {columns.actions ? (
                          <th className="sticky top-0 z-20 bg-[#f5f7f6] px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Actions
                          </th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white text-sm">
                      {filteredTableRows.map((r) => {
                        const canEditRow = canManage && r.can_edit !== false;
                        const outcome = getInterviewOutcome(r);
                        const syncBadge = getCalendarSyncBadge(r);
                        const slaBadge = getSlaBadge(r, nowTick, overdueHoursThreshold);
                        const safeMeet = sanitizeHttpUrl(r.meet_link);
                        return (
                          <tr key={r.id} className="transition-colors odd:bg-[#f5f7f6]/40 hover:bg-teal-50/40">
                            <td className={rowPadClass}>
                              <input
                                type="checkbox"
                                aria-label={`Select interview for ${r.candidate_full_name}`}
                                disabled={!canEditRow || r.stage !== "Interview"}
                                checked={selectedIds.includes(r.id)}
                                onChange={(e) =>
                                  setSelectedIds((prev) =>
                                    e.target.checked ? Array.from(new Set([...prev, r.id])) : prev.filter((x) => x !== r.id),
                                  )
                                }
                              />
                            </td>
                            {columns.candidate ? (
                              <td className={`${rowPadClass} font-semibold text-slate-900`}>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openDetailsFor(r)}
                                    className="text-left text-[#0f766e] hover:underline"
                                  >
                                    {r.candidate_full_name}
                                  </button>
                                  {!canEditRow ? (
                                    <span title="View-only access" className="inline-flex items-center text-slate-400">
                                      <Lock className="h-3 w-3" />
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                            ) : null}
                            {columns.jobTitle ? <td className={`${rowPadClass} text-slate-700`}>{r.job_title}</td> : null}
                            {columns.company ? <td className={`${rowPadClass} text-slate-600`}>{r.job_company ?? "—"}</td> : null}
                            {columns.scheduled ? (
                              <td className={`${rowPadClass} whitespace-nowrap`}>
                                <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${outcome.className}`}>
                                  {outcome.label}
                                </span>
                              </td>
                            ) : null}
                            {columns.sync ? (
                              <td className={`${rowPadClass} whitespace-nowrap`}>
                                <div className="flex items-center gap-1.5">
                                  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${syncBadge.className}`}>
                                    {syncBadge.label}
                                  </span>
                                  {safeMeet ? (
                                    <button
                                      type="button"
                                      onClick={() => void copyMeetLink(safeMeet)}
                                      aria-label={`Copy Google Meet link for ${r.candidate_full_name}`}
                                      title="Copy Google Meet link"
                                      className="rounded-md border border-[#e2e8f0] bg-white p-1 text-slate-600 hover:bg-teal-50 hover:text-[#0f766e]"
                                    >
                                      <Copy className="h-3 w-3" />
                                    </button>
                                  ) : null}
                                </div>
                              </td>
                            ) : null}
                            {columns.dateTime ? (
                              <td className={`${rowPadClass} whitespace-nowrap text-slate-700`}>{formatDateTime(r.interview_datetime)}</td>
                            ) : null}
                            <td className={`${rowPadClass} whitespace-nowrap`}>
                              <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${slaBadge.className}`}>
                                {slaBadge.label}
                              </span>
                            </td>
                            {columns.actions ? (
                              <td className={`${rowPadClass} whitespace-nowrap text-right`}>
                                <div className={actionBusyId === r.id ? "pointer-events-none opacity-50" : ""}>
                                  <RowActionsMenu
                                    ariaLabel={`Actions for ${r.candidate_full_name}`}
                                    items={[
                                      {
                                        type: "button" as const,
                                        label: "View details",
                                        onClick: () => openDetailsFor(r),
                                      },
                                      ...(r.candidate_id
                                        ? [
                                            {
                                              type: "link" as const,
                                              label: "Candidate Profile",
                                              href: `/candidates/${r.candidate_id}?application=${r.id}`,
                                            },
                                          ]
                                        : []),
                                      ...(safeMeet
                                        ? [
                                            {
                                              type: "link" as const,
                                              label: "Join Google Meet",
                                              href: safeMeet,
                                              icon: <Video className="h-3.5 w-3.5" />,
                                            },
                                            {
                                              type: "button" as const,
                                              label: "Copy Meet link",
                                              icon: <Copy className="h-3.5 w-3.5" />,
                                              onClick: () => void copyMeetLink(safeMeet),
                                            },
                                          ]
                                        : []),
                                      ...(canEditRow && r.stage === "Interview"
                                        ? [
                                            {
                                              type: "button" as const,
                                              label: "Reschedule",
                                              icon: <CalendarIcon className="h-3.5 w-3.5" />,
                                              onClick: () => openRescheduleFor(r),
                                            },
                                            ...(r.interview_substatus !== "completed_followup"
                                              ? [
                                                  {
                                                    type: "button" as const,
                                                    label: "Mark completed",
                                                    onClick: () => void markCompleted(r),
                                                  },
                                                ]
                                              : []),
                                            ...(r.interview_substatus !== "no_show"
                                              ? [
                                                  {
                                                    type: "button" as const,
                                                    label: "Mark no-show",
                                                    icon: <UserX className="h-3.5 w-3.5" />,
                                                    onClick: () => void markNoShow(r),
                                                  },
                                                ]
                                              : []),
                                            ...(r.interview_scheduled
                                              ? [
                                                  {
                                                    type: "button" as const,
                                                    label: "Cancel interview",
                                                    icon: <XCircle className="h-3.5 w-3.5" />,
                                                    danger: true as const,
                                                    onClick: () => void cancelInterview(r, ""),
                                                  },
                                                ]
                                              : []),
                                            {
                                              type: "button" as const,
                                              label: "Remove from board",
                                              icon: <Trash2 className="h-3.5 w-3.5" />,
                                              danger: true as const,
                                              onClick: () => void removeFromInterviewsBoardEntry(r),
                                            },
                                          ]
                                        : []),
                                    ]}
                                  />
                                </div>
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <InterviewsCalendarView
                  events={events}
                  view={calendarView}
                  date={calendarDate}
                  nowTick={nowTick}
                  canManage={canManage}
                  onNavigate={setCalendarDate}
                  onEventDrop={(args) => {
                    const app = args?.event?.resource;
                    const start = args?.start;
                    if (!app?.id || !start) return;
                    const moved = new Date(start);
                    if (!Number.isFinite(moved.getTime())) return;
                    openRescheduleFor({ ...app, interview_datetime: moved.toISOString() });
                  }}
                  onSelectEvent={openDetailsFor}
                />
              )}
            </>
          )}

          {detailsOpen && selectedInterview ? (
            <InterviewDetailsModal
              interview={selectedInterview}
              canEdit={canManage && selectedInterview.can_edit !== false}
              busy={actionBusyId === selectedInterview.id}
              packetLoading={packetLoading}
              packet={packet}
              checklist={checklist}
              cancelReason={cancelReason}
              onCancelReasonChange={setCancelReason}
              onClose={() => {
                setDetailsOpen(false);
                setCancelReason("");
              }}
              onReschedule={(app) => openRescheduleFor(app)}
              onCancel={(app) => void cancelInterview(app)}
              onMarkNoShow={(app) => void markNoShow(app)}
              onMarkCompleted={(app) => void markCompleted(app)}
              onRemoveFromBoard={(app) => void removeFromInterviewsBoardEntry(app)}
              onCopySuccess={showSuccessToast}
            />
          ) : null}

          {rescheduleOpen && selectedInterview ? (
            <InterviewRescheduleModal
              interview={selectedInterview}
              calendarStatus={calendarStatus}
              onClose={() => setRescheduleOpen(false)}
              onSaved={(updated, message) => {
                void updateInterviewInState(updated);
                setRescheduleOpen(false);
                setDetailsOpen(false);
                showSuccessToast(message);
                void mutateAlerts();
              }}
              onPermissionError={showPermissionToast}
            />
          ) : null}
        </div>
      </ModulePageFrame>
    </AccessGate>
  );
}
