"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { DragDropContext, Droppable, type DropResult } from "@hello-pangea/dnd";
import { Calendar, ClipboardList, Mail, Plus } from "lucide-react";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import type { Density } from "@/lib/useDensity";
import type { RowActionItem } from "@/components/enterprise/RowActionsMenu";
import Toast, { type ToastTone } from "@/components/Toast";
import DispositionReasonModal from "@/components/DispositionReasonModal";
import ApplicationEmailModal from "@/components/pipeline/ApplicationEmailModal";
import PipelineApplicationDrawer from "@/components/pipeline/PipelineApplicationDrawer";
import OnboardingLinkModal from "@/components/pipeline/OnboardingLinkModal";
import ScheduleInterviewModal from "@/components/pipeline/ScheduleInterviewModal";
import InterviewDecisionModal from "@/components/pipeline/InterviewDecisionModal";
import PipelineCard from "@/components/pipeline/PipelineCard";
import PipelineTableView from "@/components/pipeline/PipelineTableView";
import {
  KANBAN_ORDER,
  STAGES,
  STAGE_EMPTY_COPY,
  STAGE_HINTS,
  canEditCard,
  isStage,
  nextStages,
  sortApplications,
  stageStyles,
  type ApplicationRow,
  type CalendarConnectionStatus,
  type PipelineSort,
  type PipelineView,
  type ScreeningTestSummary,
  type Stage,
} from "@/components/pipeline/types";
import { INTELLIGENCE_V3_ENABLED } from "@/lib/featureFlags";
import { toToastTone, toastMsForTone } from "@/lib/operationFeedback";
import ViewportPortal from "@/components/ui/ViewportPortal";
import SearchableSelect from "@/components/ui/SearchableSelect";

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
  onToggleSelectAllVisible,
  wipLimitsOverride,
  staleDaysThreshold = 7,
  isRefreshing = false,
  view = "kanban",
  activeStage = "",
  showRejected = false,
  sort = "recent",
  onOpenAddCandidate,
  focusApplicationId = null,
  onFocusHandled,
}: {
  applications: ApplicationRow[];
  onStageUpdated: (updated: ApplicationRow) => void;
  onRefreshRequested?: () => void;
  onApplicationRemoved?: (applicationId: number) => void;
  canManage?: boolean;
  density?: Density;
  recruiters?: { id: number; full_name: string }[];
  currentUserId?: number;
  bulkSelectMode?: boolean;
  selectedApplicationIds?: Set<number>;
  onToggleApplicationSelected?: (applicationId: number) => void;
  onToggleSelectAllVisible?: (ids: number[], selectAll: boolean) => void;
  /** Opt-in only: WIP warnings appear only when explicitly configured on a job. */
  wipLimitsOverride?: Partial<Record<Stage, number>>;
  staleDaysThreshold?: number;
  isRefreshing?: boolean;
  view?: PipelineView;
  activeStage?: Stage | "";
  showRejected?: boolean;
  sort?: PipelineSort;
  onOpenAddCandidate?: () => void;
  focusApplicationId?: number | null;
  onFocusHandled?: () => void;
}) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [localApplications, setLocalApplications] = useState<ApplicationRow[]>(applications);
  const dragInFlightRef = useRef(false);
  const dragSessionRef = useRef(false);
  const lastOptimisticMoveAtRef = useRef(0);

  const [scheduleModal, setScheduleModal] = useState<{ mode: "schedule" | "reschedule"; app: ApplicationRow } | null>(null);
  const [calendarStatus, setCalendarStatus] = useState<CalendarConnectionStatus>(null);
  const [decisionApp, setDecisionApp] = useState<ApplicationRow | null>(null);
  const [decisionAudience, setDecisionAudience] = useState<"client" | "internal">("client");
  const [decisionSendEmail, setDecisionSendEmail] = useState(false);

  const [screeningByApplication, setScreeningByApplication] = useState<Record<number, ScreeningTestSummary | null>>({});
  const [screeningFetchError, setScreeningFetchError] = useState(false);
  const [riskByApplicationId, setRiskByApplicationId] = useState<Record<number, number>>({});

  const [toast, setToast] = useState<{
    message: string;
    variant: ToastTone;
    detail?: string;
    autoHideMs?: number;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);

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
  const [drawerApp, setDrawerApp] = useState<ApplicationRow | null>(null);
  const [onboardingApp, setOnboardingApp] = useState<ApplicationRow | null>(null);
  const lastFocusedRef = useRef<number | null>(null);

  const showError = useCallback((message: string) => {
    setToast({ message, variant: toToastTone("error"), autoHideMs: toastMsForTone("error") });
  }, []);

  const showSuccess = useCallback((message: string, undo?: { onUndo: () => void }) => {
    setToast({
      message,
      variant: toToastTone("success"),
      autoHideMs: undo ? 6000 : 1800,
      actionLabel: undo ? "Undo" : undefined,
      onAction: undo ? undo.onUndo : undefined,
    });
  }, []);

  const showPartial = useCallback((message: string, detail?: string) => {
    setToast({
      message,
      detail,
      variant: toToastTone("partial"),
      autoHideMs: toastMsForTone("partial"),
    });
  }, []);

  const notifyForbidden = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 403) {
      setToast({
        message: `${String(err.message)} — enable pipeline.manage (or admin) to update stages and interviews.`,
        variant: "blocked",
        autoHideMs: toastMsForTone("blocked"),
      });
      return true;
    }
    return false;
  }, []);

  // Auto-open drawer when linked from e.g. 409 "Open existing card"
  useEffect(() => {
    if (!focusApplicationId || lastFocusedRef.current === focusApplicationId) return;
    const match = localApplications.find((a) => a.id === focusApplicationId);
    if (match) {
      lastFocusedRef.current = focusApplicationId;
      setDrawerApp(match);
      onFocusHandled?.();
    }
  }, [focusApplicationId, localApplications, onFocusHandled]);

  // Keep drawerApp in sync when localApplications updates (e.g. stage or owner change from drawer)
  useEffect(() => {
    if (!drawerApp) return;
    const fresh = localApplications.find((a) => a.id === drawerApp.id);
    if (fresh && fresh !== drawerApp) setDrawerApp(fresh);
    if (!fresh) setDrawerApp(null);
  }, [drawerApp, localApplications]);

  const dndDisabled =
    !canManage ||
    busyId !== null ||
    scheduleModal !== null ||
    decisionApp !== null ||
    emailModalApp !== null ||
    drawerApp !== null ||
    bulkSelectMode;

  const columnPad = density === "comfortable" ? "p-3.5" : "p-3";
  const cardPad = density === "comfortable" ? "p-3.5" : "p-3";
  const cardGap = density === "comfortable" ? "space-y-2.5" : "space-y-2";
  const cardTitleClass = density === "ultra" ? "text-xs font-semibold text-slate-900 truncate" : "text-sm font-semibold text-slate-900 truncate";
  const cardSubClass = density === "ultra" ? "text-[11px] text-slate-600 truncate" : "text-xs text-slate-600 truncate";
  const wipEffective = useMemo(() => wipLimitsOverride ?? {}, [wipLimitsOverride]);

  const sortedApplications = useMemo(() => sortApplications(localApplications, sort), [localApplications, sort]);

  const grouped = useMemo(() => {
    const map: Record<Stage, ApplicationRow[]> = {
      Applied: [],
      Screening: [],
      "Screening Failed": [],
      Interview: [],
      Selected: [],
      Rejected: [],
    };
    for (const a of sortedApplications) {
      const stage = isStage(a.stage) ? a.stage : "Applied";
      map[stage].push(a);
    }
    return map;
  }, [sortedApplications]);

  const visibleColumns = useMemo(() => {
    if (activeStage) return [activeStage];
    return KANBAN_ORDER.filter((stage) => {
      if (stage === "Rejected" && !showRejected) return false;
      if (stage === "Screening Failed" && grouped["Screening Failed"].length === 0) return false;
      return true;
    });
  }, [activeStage, grouped, showRejected]);

  const tableRows = useMemo(() => {
    if (activeStage) return sortedApplications.filter((a) => a.stage === activeStage);
    if (!showRejected) return sortedApplications.filter((a) => a.stage !== "Rejected");
    return sortedApplications;
  }, [activeStage, showRejected, sortedApplications]);

  const reconcileLocalApplication = useCallback((updated: ApplicationRow) => {
    setLocalApplications((prev) => {
      const hasRow = prev.some((row) => row.id === updated.id);
      if (!hasRow) return prev;
      return prev.map((row) => (row.id === updated.id ? { ...row, ...updated, stage: updated.stage } : row));
    });
  }, []);

  const surfacePatchFeedback = useCallback(
    (updated: ApplicationRow, okMessage: string, undo?: { onUndo: () => void }) => {
      if (updated.operation_status === "partial" || updated.partial_error) {
        showPartial(
          updated.user_message || "Update saved, but some follow-up actions failed. Refresh to confirm latest state."
        );
        return;
      }
      if (updated.calendar_sync_status === "calendar_sync_failed") {
        showPartial(okMessage, "Google Calendar sync failed — check Settings or retry the invite.");
        return;
      }
      showSuccess(okMessage, undo);
    },
    [showPartial, showSuccess]
  );

  const optimisticallyPatchApplication = useCallback((applicationId: number, patch: Partial<ApplicationRow>) => {
    lastOptimisticMoveAtRef.current = Date.now();
    flushSync(() => {
      setLocalApplications((prev) =>
        prev.map((row) =>
          row.id === applicationId ? { ...row, ...patch, stage: (patch.stage ?? row.stage) as Stage } : row
        )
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

  useEffect(() => {
    if (dragSessionRef.current || dragInFlightRef.current) return;
    setLocalApplications((prev) => {
      const keepLocalStage = Date.now() - lastOptimisticMoveAtRef.current < 2000;
      const prevMap = new Map(prev.map((x) => [x.id, x]));
      return applications.map((a) => {
        const local = prevMap.get(a.id);
        if (!local) return a;
        if (keepLocalStage && local.stage !== a.stage) {
          return { ...a, stage: local.stage };
        }
        return { ...local, ...a };
      });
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
      setScreeningFetchError(false);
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
        setScreeningFetchError(false);
      } catch {
        if (!cancelled) {
          setScreeningByApplication({});
          setScreeningFetchError(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [screeningIdsKey]);

  const revertStageMove = useCallback(
    async (applicationId: number, stage: Stage) => {
      if (!canManage) return;
      setBusyId(applicationId);
      setToast(null);
      try {
        const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: applicationId,
            stage,
            stage_change_reason: "Undo last pipeline drag",
          }),
        });
        reconcileLocalApplication(updated);
        onStageUpdated(updated);
        onRefreshRequested?.();
        surfacePatchFeedback(updated, `Restored to ${stage}.`);
      } catch (err: unknown) {
        if (!notifyForbidden(err)) showError(err instanceof Error ? err.message : "Undo failed");
      } finally {
        setBusyId(null);
      }
    },
    [canManage, notifyForbidden, onRefreshRequested, onStageUpdated, reconcileLocalApplication, showError, surfacePatchFeedback]
  );

  async function updateStage(id: number, stage: Stage) {
    const app = localApplications.find((a) => a.id === id);
    if (!app || !canEditCard(app, canManage)) {
      showError("This application is read-only for your account.");
      return;
    }
    if (app.stage === stage) return;
    if (stage === "Rejected") {
      setPendingReject({ kind: "stage", app });
      return;
    }
    setBusyId(id);
    const previousApplications = localApplications;
    try {
      const optimisticUpdated = { ...app, stage, updated_at: new Date().toISOString() };
      optimisticallyPatchApplication(id, optimisticUpdated);
      onStageUpdated(optimisticUpdated);
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, stage }),
      });
      reconcileLocalApplication(updated);
      onStageUpdated(updated);
      onRefreshRequested?.();
      surfacePatchFeedback(updated, `Moved to ${stage}.`, {
        onUndo: () => void revertStageMove(id, app.stage),
      });
    } catch (err: any) {
      flushSync(() => setLocalApplications(previousApplications));
      onStageUpdated(app);
      if (!notifyForbidden(err)) {
        const status = typeof err?.status === "number" ? ` (${err.status})` : "";
        showError((err?.message || "Something went wrong") + status);
      }
    } finally {
      setBusyId(null);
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

  function handleDragEnd(result: DropResult) {
    try {
      if (result.reason === "CANCEL") return;
      if (!canManage) {
        showError("You need pipeline.manage permission to move cards.");
        return;
      }
      const { destination, source, draggableId } = result;
      if (!destination) return;
      // Same-column vertical drag disabled — ordering is controlled by the Sort dropdown.
      if (destination.droppableId === source.droppableId) return;
      if (dndDisabled) return;

      const dest = destination.droppableId;
      const src = source.droppableId;
      if (!isStage(dest) || !isStage(src)) return;

      const appId = parseApplicationDraggableId(draggableId);
      if (appId === null) return;

      const app = localApplications.find((a) => a.id === appId);
      if (!app) return;
      if (!canEditCard(app, canManage)) {
        showError("This application is read-only for your account.");
        return;
      }
      if (app.stage === dest) return;
      if (dest === "Rejected") {
        setPendingReject({ kind: "drag", app });
        return;
      }

      const prevLocalApps = localApplications;
      dragInFlightRef.current = true;
      lastOptimisticMoveAtRef.current = Date.now();
      setBusyId(appId);
      flushSync(() =>
        setLocalApplications((prev) =>
          prev.map((row) => (row.id === appId ? { ...row, stage: dest, updated_at: new Date().toISOString() } : row))
        )
      );

      void (async () => {
        try {
          const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: appId, stage: dest }),
          });
          onStageUpdated(updated);
          onRefreshRequested?.();
          setLocalApplications((prev) =>
            prev.map((row) => (row.id === updated.id ? { ...row, ...updated, stage: dest } : row))
          );
          surfacePatchFeedback(updated, `Moved to ${dest}.`, {
            onUndo: () => void revertStageMove(appId, src),
          });
          if (dest === "Interview" && !app.interview_datetime) {
            setBusyId(null);
            setScheduleModal({ mode: "schedule", app: updated });
          }
        } catch (err: any) {
          flushSync(() => setLocalApplications(prevLocalApps));
          if (!notifyForbidden(err)) {
            const status = typeof err?.status === "number" ? ` (${err.status})` : "";
            showError((err?.message || "Something went wrong") + status);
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

  async function updateInterviewSubstatus(
    app: ApplicationRow,
    substatus: NonNullable<ApplicationRow["interview_substatus"]>
  ) {
    setBusyId(app.id);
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
      onRefreshRequested?.();
      surfacePatchFeedback(
        updated,
        substatus === "completed_followup"
          ? "Interview marked completed. Follow-up for next round is pending."
          : "Candidate marked as no-show."
      );
      setDecisionApp(null);
    } catch (err: any) {
      if (!notifyForbidden(err)) showError(err.message || "Failed to update interview status");
    } finally {
      setBusyId(null);
    }
  }

  async function takeInterviewDecision(
    app: ApplicationRow,
    decision: "next_round" | "final_selected" | "rejected",
    audience: "client" | "internal" = "client"
  ) {
    if (decision === "rejected") {
      const shouldSendEmail = decisionSendEmail;
      setDecisionApp(null);
      setDecisionSendEmail(false);
      setPendingReject({ kind: "interview", app, sendEmail: shouldSendEmail });
      return;
    }
    setBusyId(app.id);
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
      onRefreshRequested?.();
      const message =
        decision === "next_round"
          ? audience === "internal"
            ? "Moved to next round (internal — no candidate email)."
            : decisionSendEmail
              ? "Moved to next round and candidate email sent."
              : "Moved to next round."
          : audience === "internal"
            ? "Marked selected (internal — no candidate email)."
            : decisionSendEmail
              ? "Candidate marked selected and email sent."
              : "Candidate marked selected and moved from Interview.";
      surfacePatchFeedback(updated, message);
      setDecisionApp(null);
    } catch (err: any) {
      if (!notifyForbidden(err)) showError(err.message || "Failed to update interview decision");
    } finally {
      setBusyId(null);
    }
  }

  async function submitRejectDisposition(reasonId: number) {
    if (!pendingReject) return;
    if (!Number.isFinite(reasonId) || reasonId <= 0) {
      showError("Select a disposition reason before rejecting.");
      return;
    }
    const app = pendingReject.app;
    setBusyId(app.id);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          pendingReject.kind === "interview"
            ? {
                id: app.id,
                interview_decision: "rejected",
                send_email: pendingReject.sendEmail === true,
                disposition_reason_id: reasonId,
              }
            : {
                id: app.id,
                stage: "Rejected",
                disposition_reason_id: reasonId,
              }
        ),
      });
      reconcileLocalApplication(updated);
      onStageUpdated(updated);
      onRefreshRequested?.();
      surfacePatchFeedback(
        updated,
        pendingReject.kind === "interview"
          ? pendingReject.sendEmail
            ? "Candidate marked rejected and candidate email sent."
            : "Candidate marked rejected at current round."
          : "Candidate moved to Rejected."
      );
      setPendingReject(null);
    } catch (err: any) {
      if (!notifyForbidden(err)) showError(err.message || "Failed to update");
    } finally {
      setBusyId(null);
    }
  }

  async function patchAssignedRecruiter(app: ApplicationRow, newUserId: number | null) {
    setBusyId(app.id);
    try {
      const updated = await apiFetchJson<ApplicationRow>("/api/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: app.id, assigned_recruiter_user_id: newUserId }),
      });
      onStageUpdated(updated);
      onRefreshRequested?.();
      setLocalApplications((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)));
      showSuccess(newUserId == null ? "Owner cleared." : "Owner updated.");
      setChangeRecruiterApp(null);
    } catch (err: unknown) {
      if (!notifyForbidden(err)) showError(err instanceof Error ? err.message : "Failed to update owner");
    } finally {
      setBusyId(null);
    }
  }

  async function confirmRemoveFromPipeline(app: ApplicationRow) {
    setBusyId(app.id);
    try {
      await apiFetchJson(`/api/applications/${app.id}`, { method: "DELETE" });
      setLocalApplications((prev) => prev.filter((x) => x.id !== app.id));
      onApplicationRemoved?.(app.id);
      setRemoveConfirmApp(null);
      showSuccess("Removed from pipeline.");
    } catch (err: unknown) {
      if (!notifyForbidden(err)) showError(err instanceof Error ? err.message : "Failed to remove");
    } finally {
      setBusyId(null);
    }
  }

  async function resendScreeningTest(applicationId: number) {
    if (!canManage) {
      showError("You need pipeline.manage permission to resend tests.");
      return;
    }
    setBusyId(applicationId);
    try {
      await apiFetchJson(`/api/screening-tests/by-application/${applicationId}/resend`, { method: "POST" });
      showSuccess("Screening test resent.");
      const latest = await apiFetchJson<{ test: ScreeningTestSummary | null }>(
        `/api/screening-tests/by-application/${applicationId}`
      );
      setScreeningByApplication((prev) => ({ ...prev, [applicationId]: latest.test || null }));
    } catch (err: any) {
      if (!notifyForbidden(err)) showError(err.message || "Failed to resend screening test");
    } finally {
      setBusyId(null);
    }
  }

  function buildCardActionItems(a: ApplicationRow, stage: Stage): RowActionItem[] {
    const items: RowActionItem[] = [
      { type: "button", label: "Application details…", onClick: () => setDrawerApp(a) },
    ];
    if (!canEditCard(a, canManage)) return items;

    items.push({
      type: "button",
      label: "Draft / send email…",
      icon: <Mail className="h-3.5 w-3.5" />,
      onClick: () => setEmailModalApp(a),
    });

    if (stage === "Interview") {
      items.push({
        type: "button",
        label: a.interview_datetime ? "Reschedule interview" : "Schedule interview",
        icon: <Calendar className="h-3.5 w-3.5" />,
        onClick: () => setScheduleModal({ mode: a.interview_datetime ? "reschedule" : "schedule", app: a }),
      });
      items.push({
        type: "button",
        label: "Interview decision…",
        icon: <ClipboardList className="h-3.5 w-3.5" />,
        onClick: () => {
          setDecisionApp(a);
          setDecisionAudience("client");
          setDecisionSendEmail(false);
        },
      });
      if (a.interview_substatus !== "completed_followup") {
        items.push({ type: "button", label: "Mark completed", onClick: () => void updateInterviewSubstatus(a, "completed_followup") });
      }
      if (a.interview_substatus !== "no_show") {
        items.push({ type: "button", label: "Mark no show", onClick: () => void updateInterviewSubstatus(a, "no_show") });
      }
    } else {
      for (const s of nextStages(stage)) {
        items.push({
          type: "button",
          label: s === "Interview" ? "Move to Interview" : `Move to ${s}`,
          onClick: () => {
            if (s === "Interview") setScheduleModal({ mode: "schedule", app: a });
            else void updateStage(a.id, s);
          },
        });
      }
      if (stage === "Screening" || stage === "Screening Failed") {
        items.push({ type: "button", label: "Resend screening test", onClick: () => void resendScreeningTest(a.id) });
      }
      if (stage === "Selected") {
        items.push({
          type: "button",
          label: a.onboarding_status ? "Resend onboarding link…" : "Send onboarding link…",
          onClick: () => setOnboardingApp(a),
        });
      }
    }

    items.push({
      type: "button",
      label: "Change recruiter…",
      onClick: () => {
        setChangeRecruiterApp(a);
        setChangeRecruiterUserId(a.assigned_recruiter_user_id != null ? String(a.assigned_recruiter_user_id) : "");
      },
    });
    items.push({
      type: "button",
      label: "Remove from pipeline",
      onClick: () => setRemoveConfirmApp(a),
    });
    return items;
  }

  return (
    <div className="space-y-3">
      {emailModalApp ? <ApplicationEmailModal application={emailModalApp} onClose={() => setEmailModalApp(null)} /> : null}
      {onboardingApp ? (
        <OnboardingLinkModal
          application={onboardingApp}
          onClose={() => setOnboardingApp(null)}
          onSent={() => {
            onRefreshRequested?.();
            showSuccess("Onboarding link sent. Copy the link before closing.");
          }}
        />
      ) : null}
      {toast ? (
        <Toast
          message={toast.message}
          detail={toast.detail}
          variant={toast.variant}
          actionLabel={toast.actionLabel}
          onAction={toast.onAction}
          onClose={() => setToast(null)}
          autoHideMs={toast.autoHideMs ?? 2500}
        />
      ) : null}
      <PipelineApplicationDrawer
        app={drawerApp}
        currentUserId={currentUserId}
        recruiters={recruiters}
        screeningSummary={drawerApp ? screeningByApplication[drawerApp.id] : null}
        screeningUnavailable={screeningFetchError}
        riskScore={drawerApp ? riskByApplicationId[drawerApp.id] : undefined}
        busy={drawerApp ? busyId === drawerApp.id : false}
        readOnly={drawerApp ? !canEditCard(drawerApp, canManage) : false}
        onClose={() => setDrawerApp(null)}
        onStageChange={(stage) => {
          if (drawerApp) void updateStage(drawerApp.id, stage);
        }}
        onOwnerChange={(uid) => {
          if (drawerApp) void patchAssignedRecruiter(drawerApp, uid);
        }}
        onSchedule={() => {
          if (drawerApp) setScheduleModal({ mode: "schedule", app: drawerApp });
        }}
        onReschedule={() => {
          if (drawerApp) setScheduleModal({ mode: "reschedule", app: drawerApp });
        }}
        onDecision={() => {
          if (drawerApp) {
            setDecisionApp(drawerApp);
            setDecisionAudience("client");
            setDecisionSendEmail(false);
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
        onOnboarding={() => {
          if (drawerApp) setOnboardingApp(drawerApp);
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
            <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close" data-viewport-close />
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
                  ...recruiters.map((r) => ({ value: String(r.id), label: r.full_name })),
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
                  className="rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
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
            <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close" data-viewport-close />
            <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
              <h3 className="text-lg font-semibold text-slate-900">Remove from pipeline?</h3>
              <p className="mt-2 text-sm text-slate-600">
                This removes the application for <strong>{removeConfirmApp.candidate_full_name}</strong> on{" "}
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

      {scheduleModal ? (
        <ScheduleInterviewModal
          mode={scheduleModal.mode}
          app={scheduleModal.app}
          calendarStatus={calendarStatus}
          onClose={() => setScheduleModal(null)}
          onForbidden={notifyForbidden}
          onOptimisticPatch={(appId, patch) => {
            optimisticallyPatchApplication(appId, patch);
            const row = localApplications.find((r) => r.id === appId);
            if (row) onStageUpdated({ ...row, ...patch, stage: (patch.stage ?? row.stage) as Stage });
          }}
          onSaved={({ updated, message, partialWarning }) => {
            reconcileLocalApplication(updated);
            onStageUpdated(updated);
            onRefreshRequested?.();
            setScheduleModal(null);
            if (partialWarning) showPartial(partialWarning);
            else showSuccess(message);
          }}
        />
      ) : null}

      {decisionApp ? (
        <InterviewDecisionModal
          app={decisionApp}
          busy={busyId === decisionApp.id}
          sendEmail={decisionSendEmail}
          audience={decisionAudience}
          onSendEmailChange={setDecisionSendEmail}
          onAudienceChange={setDecisionAudience}
          onDecision={(decision) => void takeInterviewDecision(decisionApp, decision, decisionAudience)}
          onClose={() => setDecisionApp(null)}
        />
      ) : null}

      {view === "table" ? (
        <div className={isRefreshing ? "opacity-[0.97]" : ""}>
          <PipelineTableView
            applications={tableRows}
            canManage={canManage}
            bulkSelectMode={bulkSelectMode}
            selectedApplicationIds={selectedApplicationIds}
            onToggleApplicationSelected={onToggleApplicationSelected}
            onToggleSelectAllVisible={onToggleSelectAllVisible}
            currentUserId={currentUserId}
            staleDaysThreshold={staleDaysThreshold}
            screeningByApplication={screeningByApplication}
            screeningUnavailable={screeningFetchError}
            busyId={busyId}
            buildActionItems={buildCardActionItems}
            onOpenDetails={(row) => setDrawerApp(row)}
            onSchedule={(row) => setScheduleModal({ mode: row.interview_datetime ? "reschedule" : "schedule", app: row })}
            onDecision={(row) => {
              setDecisionApp(row);
              setDecisionAudience("client");
              setDecisionSendEmail(false);
            }}
            onEmail={(row) => setEmailModalApp(row)}
            onOnboarding={(row) => setOnboardingApp(row)}
          />
        </div>
      ) : (
        <DragDropContext onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
          <div
            className={[
              "overflow-x-auto pb-2 touch-pan-y max-md:snap-x max-md:snap-mandatory",
              isRefreshing ? "opacity-[0.97]" : "",
            ].join(" ")}
          >
            <div className="flex items-stretch gap-3">
              {visibleColumns.map((stage) => {
                const isSingle = visibleColumns.length === 1;
                const count = grouped[stage].length;
                const wip = wipEffective[stage];
                return (
                  <div
                    key={stage}
                    className={[
                      "flex flex-col rounded-2xl border border-slate-200 bg-slate-50/70 max-md:snap-start dark:border-slate-700 dark:bg-slate-900/50",
                      columnPad,
                      isSingle ? "w-full max-w-xl" : "min-w-[285px] flex-1 basis-[290px]",
                    ].join(" ")}
                  >
                    {typeof wip === "number" && count > wip ? (
                      <div className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700">
                        Over WIP limit ({count}/{wip})
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between gap-2 pb-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">{stage}</span>
                        <span
                          className={[
                            "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums",
                            stageStyles[stage].badgeBg,
                            stageStyles[stage].badgeText,
                          ].join(" ")}
                        >
                          {count}
                        </span>
                      </div>
                      {onOpenAddCandidate && canManage && stage !== "Rejected" ? (
                        <button
                          type="button"
                          onClick={onOpenAddCandidate}
                          title={`Add candidate (${STAGE_HINTS[stage]})`}
                          aria-label={`Add candidate to ${stage}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white hover:text-[#0f766e]"
                        >
                          <Plus className="h-4 w-4" aria-hidden />
                        </button>
                      ) : null}
                    </div>

                    <Droppable droppableId={stage} ignoreContainerClipping>
                      {(provided, snapshot) => (
                        <div
                          ref={provided.innerRef}
                          {...provided.droppableProps}
                          className={[
                            "min-h-[220px] max-h-[68vh] flex-1 overflow-y-auto overscroll-y-contain rounded-xl pr-0.5 touch-pan-y transition-[background-color,box-shadow] duration-150",
                            snapshot.isDraggingOver
                              ? "bg-[#0f766e]/5 ring-2 ring-dashed ring-[#0f766e]/60 dark:bg-teal-950/30"
                              : "",
                            cardGap,
                          ].join(" ")}
                        >
                          {grouped[stage].map((a, index) => (
                            <PipelineCard
                              key={a.id}
                              app={a}
                              index={index}
                              stage={stage}
                              canManage={canManage}
                              dndDisabled={dndDisabled}
                              bulkSelectMode={bulkSelectMode}
                              selected={Boolean(selectedApplicationIds?.has(a.id))}
                              onToggleSelected={onToggleApplicationSelected}
                              busy={busyId === a.id}
                              cardPad={cardPad}
                              cardTitleClass={cardTitleClass}
                              cardSubClass={cardSubClass}
                              staleDaysThreshold={staleDaysThreshold}
                              riskScore={riskByApplicationId[a.id]}
                              screeningSummary={screeningByApplication[a.id]}
                              screeningUnavailable={screeningFetchError}
                              currentUserId={currentUserId}
                              actionItems={buildCardActionItems(a, stage)}
                              onOpenDetails={(row) => setDrawerApp(row)}
                              onSchedule={(row) =>
                                setScheduleModal({ mode: row.interview_datetime ? "reschedule" : "schedule", app: row })
                              }
                              onDecision={(row) => {
                                setDecisionApp(row);
                                setDecisionAudience("client");
                                setDecisionSendEmail(false);
                              }}
                            />
                          ))}

                          {count === 0 && (
                            <div className="rounded-xl border border-dashed border-slate-200 bg-white/80 p-5 text-center">
                              <div className="text-xs font-semibold text-slate-700">{STAGE_EMPTY_COPY[stage].title}</div>
                              <div className="mt-1 text-[11px] leading-relaxed text-slate-500">
                                {STAGE_EMPTY_COPY[stage].hint}
                              </div>
                            </div>
                          )}

                          {provided.placeholder}
                        </div>
                      )}
                    </Droppable>
                  </div>
                );
              })}
            </div>
          </div>
        </DragDropContext>
      )}
    </div>
  );
}
