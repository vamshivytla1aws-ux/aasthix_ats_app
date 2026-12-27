"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSWRConfig } from "swr";
import {
  Activity,
  ArrowRight,
  BriefcaseBusiness,
  ChevronDown,
  ChevronUp,
  Clock3,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  UsersRound,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import AccessGate from "@/components/AccessGate";
import DashboardAttendanceCard, { DASHBOARD_ATTENDANCE_KEY } from "@/components/attendance/DashboardAttendanceCard";
import DashboardWorklist, { DASHBOARD_WORKLIST_KEY } from "@/components/DashboardWorklist";
import {
  AnimatedBar,
  AnimatedCount,
  ATS_EASE,
  LiveDot,
  SkeletonShimmer,
  StaggerGroup,
  StaggerItem,
} from "@/components/ui/MotionPrimitives";
import { apiFetchJson } from "@/lib/apiClient";
import { formatInAtsTimezone } from "@/lib/timezones";
import { UI } from "@/lib/ui";
import { useAuthSession } from "@/lib/useAuthSession";

const HrAssistantPanel = dynamic(() => import("@/components/hrAssistant/HrAssistantPanel"), {
  ssr: false,
  loading: () => (
    <div className={`${UI.enterprise.elevatedCard} p-6 text-sm text-[var(--ats-text-muted)]`}>
      Loading HR Assistant…
    </div>
  ),
});

type Stage = "Applied" | "Screening" | "Screening Failed" | "Interview" | "Selected" | "Rejected";
const STAGES: Stage[] = ["Applied", "Screening", "Screening Failed", "Interview", "Selected", "Rejected"];

type DashboardSummaryPayload = {
  jobs: {
    open: number;
    closed: number;
    draft?: number;
    pending_approval?: number;
    on_hold?: number;
    filled?: number;
    allowed: boolean;
  };
  candidates: { total: number; allowed: boolean };
  applications: {
    total: number;
    active_total?: number;
    unknown_stage_count?: number;
    per_stage: Record<string, number>;
    conversion_rate: number;
    conversion_denominator?: string;
    allowed: boolean;
  };
  generated_at?: string;
  partial_errors: string[];
};

type DashboardSlaPayload = {
  stale_in_stage_over_days: number;
  stale_days_threshold: number;
  interview_overdue_after_hours: number;
  interview_stale_hours_threshold: number;
  combined_at_risk?: number;
};

type InterviewAlert = {
  id: number;
  type: "ongoing" | "upcoming";
  candidate_full_name: string;
  job_title?: string | null;
  interview_datetime: string | null;
  message: string;
};

function MetricCard({
  title,
  value,
  detail,
  icon,
  href,
}: {
  title: string;
  value: React.ReactNode;
  detail: string;
  icon: React.ReactNode;
  href?: string;
}) {
  const body = (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--ats-text-soft)]">
          {title}
        </div>
        <div className="mt-2 text-3xl font-semibold tracking-tight text-[var(--ats-text)]">{value}</div>
        <div className="mt-1 text-xs leading-5 text-[var(--ats-text-muted)]">{detail}</div>
      </div>
      <div className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] text-[var(--ats-primary)]">
        {icon}
      </div>
    </div>
  );

  if (href) {
    return (
      <Link
        href={href}
        className={`${UI.enterprise.metricCard} block transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--ats-primary)] hover:bg-[var(--ats-bg-panel)] hover:shadow-md`}
      >
        {body}
      </Link>
    );
  }
  return <div className={UI.enterprise.metricCard}>{body}</div>;
}

function formatIstDateTime(value: string | null | undefined) {
  if (!value) return "—";
  return `${formatInAtsTimezone(value)} IST`;
}

export default function DashboardPage() {
  const { data: sessionData } = useAuthSession();
  const { mutate: mutateSwr } = useSWRConfig();
  const permissions = useMemo(() => sessionData?.permissions ?? {}, [sessionData?.permissions]);

  const canJobs = permissions["jobs.view"] === true;
  const canManageJobs = permissions["jobs.manage"] === true;
  const canCandidates = permissions["candidates.view"] === true;
  const canManageCandidates = permissions["candidates.manage"] === true;
  const canPipeline = permissions["pipeline.view"] === true;
  const canInterviews = permissions["interviews.view"] === true;
  const canAttendanceSelf = permissions["attendance.view_self"] === true;
  const canRecordAttendance = permissions["attendance.manage_self"] === true;
  const canLoadSummary = Boolean(sessionData) && (canJobs || canCandidates || canPipeline || permissions["dashboard.view"] === true);

  const [summary, setSummary] = useState<DashboardSummaryPayload | null>(null);
  const [sla, setSla] = useState<DashboardSlaPayload | null>(null);
  const [alerts, setAlerts] = useState<InterviewAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partialError, setPartialError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);

  const loadAlerts = useCallback(async () => {
    if (!canInterviews) {
      setAlerts([]);
      return;
    }
    try {
      const data = await apiFetchJson<{ alerts: InterviewAlert[] }>("/api/interviews/alerts");
      setAlerts(data.alerts || []);
    } catch {
      // keep dashboard functional even if alerts fail
    }
  }, [canInterviews]);

  const load = useCallback(
    async (opts?: { background?: boolean }) => {
      if (!sessionData) return;
      if (opts?.background) setRefreshing(true);
      else setLoading(true);
      setError(null);
      setPartialError(null);

      try {
        const [summaryResult, slaResult] = await Promise.allSettled([
          canLoadSummary ? apiFetchJson<DashboardSummaryPayload>("/api/dashboard/summary") : Promise.resolve(null),
          canPipeline ? apiFetchJson<DashboardSlaPayload>("/api/dashboard/sla") : Promise.resolve(null),
        ]);

        const partialMessages: string[] = [];
        if (canLoadSummary) {
          if (summaryResult.status === "fulfilled" && summaryResult.value) {
            setSummary(summaryResult.value);
            if (summaryResult.value.partial_errors?.length) {
              partialMessages.push(`Some metrics could not be loaded: ${summaryResult.value.partial_errors.join(", ")}.`);
            }
          } else {
            setError("Dashboard data is temporarily unavailable. Try refreshing.");
          }
        }
        if (canPipeline) {
          if (slaResult.status === "fulfilled" && slaResult.value) {
            setSla(slaResult.value);
          } else if (summaryResult.status === "fulfilled") {
            partialMessages.push("SLA telemetry is temporarily unavailable.");
          }
        }
        if (partialMessages.length > 0) setPartialError(partialMessages.join(" "));
        setLastUpdated(new Date().toISOString());
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionData, canLoadSummary, canPipeline],
  );

  useEffect(() => {
    if (!sessionData) return;
    void load();
    void loadAlerts();
  }, [sessionData, load, loadAlerts]);

  useEffect(() => {
    if (!canInterviews) return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadAlerts();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [canInterviews, loadAlerts]);

  const handleRefreshAll = useCallback(() => {
    void load({ background: true });
    void loadAlerts();
    void mutateSwr(DASHBOARD_WORKLIST_KEY);
    if (canAttendanceSelf) void mutateSwr(DASHBOARD_ATTENDANCE_KEY);
  }, [load, loadAlerts, mutateSwr, canAttendanceSelf]);

  const perStage = useMemo(() => {
    const counts: Record<Stage, number> = {
      Applied: 0,
      Screening: 0,
      "Screening Failed": 0,
      Interview: 0,
      Selected: 0,
      Rejected: 0,
    };
    const raw = summary?.applications?.per_stage;
    if (raw) {
      for (const s of STAGES) counts[s] = Number(raw[s] || 0);
    }
    return counts;
  }, [summary]);

  const openJobs = summary?.jobs?.open ?? 0;
  const closedJobs = summary?.jobs?.closed ?? 0;
  const draftJobs = summary?.jobs?.draft ?? 0;
  const pendingApprovalJobs = summary?.jobs?.pending_approval ?? 0;
  const onHoldJobs = summary?.jobs?.on_hold ?? 0;
  const filledJobs = summary?.jobs?.filled ?? 0;
  const totalCandidates = summary?.candidates?.total ?? 0;
  const totalApplications = summary?.applications?.total ?? 0;
  const activeApplications = summary?.applications?.active_total ?? totalApplications;
  const unknownStageCount = summary?.applications?.unknown_stage_count ?? 0;
  const conversionRate = summary?.applications?.conversion_rate ?? 0;
  const interviewLoad = perStage.Interview;

  const alertSummary = useMemo(() => {
    const ongoing = alerts.filter((a) => a.type === "ongoing").length;
    const upcoming = alerts.filter((a) => a.type === "upcoming").length;
    return { ongoing, upcoming };
  }, [alerts]);

  const riskCount = sla ? (sla.combined_at_risk ?? sla.stale_in_stage_over_days + sla.interview_overdue_after_hours) : null;

  const jobDetailParts = [`${closedJobs} closed`];
  if (filledJobs > 0) jobDetailParts.push(`${filledJobs} filled`);
  if (pendingApprovalJobs > 0) jobDetailParts.push(`${pendingApprovalJobs} pending`);
  if (onHoldJobs > 0) jobDetailParts.push(`${onHoldJobs} on hold`);
  if (draftJobs > 0) jobDetailParts.push(`${draftJobs} draft`);

  const kpiCards = [
    canJobs && (
      <MetricCard
        key="jobs"
        title="Open jobs"
        href="/jobs?status=Open"
        value={<AnimatedCount value={openJobs} />}
        detail={jobDetailParts.join(" · ")}
        icon={<BriefcaseBusiness className="h-5 w-5" aria-hidden />}
      />
    ),
    canCandidates && (
      <MetricCard
        key="candidates"
        title="Candidate pool"
        href="/candidates"
        value={<AnimatedCount value={totalCandidates} />}
        detail={canPipeline ? `${activeApplications} open applications` : "Accessible candidate records"}
        icon={<UsersRound className="h-5 w-5" aria-hidden />}
      />
    ),
    canPipeline && (
      <MetricCard
        key="interviews"
        title="Interview stage"
        href="/pipeline?stage=Interview"
        value={<AnimatedCount value={interviewLoad} />}
        detail={canInterviews ? `${alertSummary.upcoming} upcoming · ${alertSummary.ongoing} live` : "Active in Interview stage"}
        icon={<Clock3 className="h-5 w-5" aria-hidden />}
      />
    ),
    canPipeline && (
      <MetricCard
        key="risk"
        title="At risk (SLA)"
        href="/pipeline?aging=1"
        value={riskCount != null ? <AnimatedCount value={riskCount} /> : "—"}
        detail={
          sla
            ? `Unique stale ≥ ${sla.stale_days_threshold}d or overdue > ${sla.interview_stale_hours_threshold}h`
            : "SLA telemetry unavailable"
        }
        icon={<ShieldAlert className="h-5 w-5" aria-hidden />}
      />
    ),
  ].filter(Boolean);

  const kpiGridCols =
    kpiCards.length >= 4
      ? "xl:grid-cols-4"
      : kpiCards.length === 3
        ? "xl:grid-cols-3"
        : "xl:grid-cols-2";

  const quickActions = [
    canManageJobs && {
      href: "/jobs?new=1",
      title: "Create job",
      body: "Open a role and assign delivery owners.",
    },
    canManageCandidates && {
      href: "/candidates",
      title: "Add candidate",
      body: "Create or import a candidate into the pool.",
    },
    canPipeline && {
      href: "/pipeline",
      title: "Manage pipeline",
      body: "Move stages and resolve aging bottlenecks.",
    },
    canInterviews && {
      href: "/interviews",
      title: "Interview desk",
      body: "Track upcoming rounds and close follow-ups.",
    },
  ].filter(Boolean) as Array<{ href: string; title: string; body: string }>;

  const hasRecruitingBody = canPipeline || canInterviews;

  return (
    <AccessGate permissionKey="dashboard.view">
      <div className="space-y-5">
        <section className={UI.enterprise.commandRail}>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--ats-primary)]">
                Workspace home
              </p>
              <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[var(--ats-text)] sm:text-3xl">
                Operations overview
              </h1>
              <p className="mt-1 text-sm text-[var(--ats-text-muted)]">
                {lastUpdated ? `Last updated ${formatIstDateTime(lastUpdated)}` : "Live counts scoped to your workspace access"}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setAssistantOpen((prev) => !prev)}
                aria-expanded={assistantOpen}
                className={UI.secondaryButton + " py-2 text-sm"}
              >
                <Sparkles className="h-4 w-4 text-[var(--ats-primary)]" aria-hidden />
                HR Assistant
                {assistantOpen ? <ChevronUp className="h-4 w-4" aria-hidden /> : <ChevronDown className="h-4 w-4" aria-hidden />}
              </button>
              <button
                type="button"
                onClick={handleRefreshAll}
                disabled={refreshing || loading}
                className={UI.primaryButton + " py-2 text-sm"}
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>
        </section>

        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color:rgb(182_65_79_/_0.35)] bg-[color:rgb(182_65_79_/_0.08)] px-4 py-3 text-sm text-[var(--ats-danger)]"
          >
            <span>{error}</span>
            <button type="button" onClick={handleRefreshAll} className={UI.secondaryButton + " py-1.5 text-xs"}>
              Retry
            </button>
          </div>
        ) : null}

        {partialError && !error ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color:rgb(169_104_19_/_0.35)] bg-[color:rgb(169_104_19_/_0.1)] px-4 py-2.5 text-xs text-[var(--ats-warning)]"
          >
            <span>{partialError}</span>
            <button type="button" onClick={handleRefreshAll} className="font-semibold underline hover:no-underline">
              Retry
            </button>
          </div>
        ) : null}

        <DashboardWorklist permissions={permissions} />

        {loading && !summary ? (
          <div className={`grid grid-cols-1 gap-4 md:grid-cols-2 ${kpiGridCols}`}>
            {Array.from({ length: Math.max(kpiCards.length, 2) }).map((_, i) => (
              <div key={i} className={`${UI.enterprise.metricCard} space-y-3`}>
                <SkeletonShimmer className="h-3 w-24 rounded" />
                <SkeletonShimmer className="h-8 w-16 rounded-md" />
                <SkeletonShimmer className="h-3 w-40 rounded" />
              </div>
            ))}
          </div>
        ) : !error && kpiCards.length > 0 ? (
          <StaggerGroup className={`grid grid-cols-1 gap-4 md:grid-cols-2 ${kpiGridCols}`}>
            {kpiCards.map((card, i) => (
              <StaggerItem key={i}>{card}</StaggerItem>
            ))}
          </StaggerGroup>
        ) : null}

        {!error && hasRecruitingBody ? (
          <div className={`grid gap-5 ${canPipeline && (canInterviews || Boolean(sla)) ? "xl:grid-cols-[1.35fr_0.65fr]" : ""}`}>
            {canPipeline ? (
              <section className={`${UI.enterprise.elevatedCard} p-5 sm:p-6`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--ats-text)]">Funnel pulse</h2>
                    <p className="mt-0.5 text-xs text-[var(--ats-text-muted)]">
                      Stage distribution · {totalApplications} total records ({activeApplications} open)
                      {unknownStageCount > 0 ? ` · ${unknownStageCount} unmapped` : ""}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3.5 py-2 text-right">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ats-text-soft)]">
                      Conversion
                    </div>
                    <div className="text-xl font-semibold text-[var(--ats-text)]">{conversionRate}%</div>
                    <div className="text-[11px] text-[var(--ats-text-muted)]">Selected ÷ total</div>
                  </div>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {STAGES.map((s, idx) => {
                    const count = perStage[s];
                    const ratio = totalApplications > 0 && count > 0 ? Math.min(1, count / totalApplications) : 0;
                    return (
                      <Link
                        key={s}
                        href={`/pipeline?stage=${encodeURIComponent(s)}`}
                        className="rounded-xl border border-[var(--ats-border-subtle)] bg-[var(--ats-bg-panel)] p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--ats-primary)] hover:bg-[var(--ats-selection)]/35 hover:shadow-sm"
                      >
                        <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--ats-text-soft)]">{s}</div>
                        <div className="mt-2 text-2xl font-semibold tracking-tight text-[var(--ats-text)]">
                          <AnimatedCount value={count} />
                        </div>
                        <div className="mt-2">
                          <AnimatedBar
                            ratio={ratio}
                            heightClassName="h-1.5"
                            trackClassName="bg-[var(--ats-border)]"
                            barClassName="bg-[var(--ats-primary)]"
                            delay={idx * 0.04}
                          />
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {canInterviews || (canPipeline && sla) ? (
            <section className={`${UI.enterprise.elevatedCard} p-5 sm:p-6`}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--ats-text)]">
                  <Activity className="h-4 w-4 text-[var(--ats-primary)]" aria-hidden />
                  Live &amp; upcoming alerts
                </h2>
                {canInterviews ? (
                  <Link href="/interviews" className="text-xs font-semibold text-[var(--ats-primary)] hover:underline">
                    View all
                  </Link>
                ) : null}
              </div>

              {canInterviews ? (
                <div className="mt-3 space-y-2">
                  {alerts.length === 0 ? (
                    <p className="rounded-xl border border-[var(--ats-border-subtle)] bg-[var(--ats-bg-panel)] p-3 text-sm text-[var(--ats-text-muted)]">
                      No live or upcoming interviews in the next hour.
                    </p>
                  ) : (
                    alerts.slice(0, 5).map((alert) => (
                      <Link
                        key={alert.id}
                        href={`/pipeline?application=${alert.id}`}
                        className="block rounded-xl border border-[var(--ats-border-subtle)] bg-[var(--ats-bg-panel)] px-3 py-2.5 transition hover:border-[var(--ats-primary)]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-[var(--ats-text)]">
                            {alert.candidate_full_name}
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              alert.type === "ongoing"
                                ? "bg-[color:rgb(22_116_84_/_0.14)] text-[var(--ats-success)]"
                                : "bg-[var(--ats-selection)] text-[var(--ats-primary)]"
                            }`}
                          >
                            {alert.type === "ongoing" ? <LiveDot className="bg-[var(--ats-success)]" /> : null}
                            {alert.type === "ongoing" ? "Live" : "Soon"}
                          </span>
                        </div>
                        {alert.job_title ? (
                          <div className="truncate text-xs text-[var(--ats-text-muted)]">{alert.job_title}</div>
                        ) : null}
                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--ats-text-soft)]">
                          <span className="truncate">{alert.message}</span>
                          <span className="shrink-0">{formatIstDateTime(alert.interview_datetime)}</span>
                        </div>
                      </Link>
                    ))
                  )}
                </div>
              ) : null}

              {canPipeline && sla ? (
                <div className="mt-4 space-y-2 border-t border-[var(--ats-border-subtle)] pt-3">
                  <Link
                    href="/pipeline?aging=1"
                    className="flex items-center justify-between rounded-xl border border-[color:rgb(169_104_19_/_0.28)] bg-[color:rgb(169_104_19_/_0.08)] px-3 py-2 text-xs transition hover:border-[var(--ats-warning)]"
                  >
                    <span className="font-semibold text-[var(--ats-text)]">Stale ≥ {sla.stale_days_threshold}d</span>
                    <span className="font-semibold text-[var(--ats-warning)]">{sla.stale_in_stage_over_days} →</span>
                  </Link>
                  <Link
                    href="/interviews?preset=overdue"
                    className="flex items-center justify-between rounded-xl border border-[color:rgb(182_65_79_/_0.28)] bg-[color:rgb(182_65_79_/_0.08)] px-3 py-2 text-xs transition hover:border-[var(--ats-danger)]"
                  >
                    <span className="font-semibold text-[var(--ats-text)]">Overdue &gt; {sla.interview_stale_hours_threshold}h</span>
                    <span className="font-semibold text-[var(--ats-danger)]">{sla.interview_overdue_after_hours} →</span>
                  </Link>
                </div>
              ) : null}
            </section>
            ) : null}
          </div>
        ) : null}

        {canAttendanceSelf ? (
          <div className="max-w-3xl">
            <DashboardAttendanceCard canRecord={canRecordAttendance} />
          </div>
        ) : null}

        <AnimatePresence initial={false}>
          {assistantOpen ? (
            <motion.div
              key="hr-assistant"
              initial={{ opacity: 0, y: -10, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.99 }}
              transition={{ duration: 0.22, ease: ATS_EASE }}
            >
              <HrAssistantPanel permissions={permissions} />
            </motion.div>
          ) : null}
        </AnimatePresence>

        {quickActions.length > 0 ? (
          <section className={`${UI.enterprise.elevatedCard} p-5 sm:p-6`}>
            <h2 className="text-base font-semibold text-[var(--ats-text)]">Quick actions</h2>
            <div className={`mt-3 grid gap-3 md:grid-cols-2 ${quickActions.length >= 4 ? "xl:grid-cols-4" : quickActions.length === 3 ? "xl:grid-cols-3" : ""}`}>
              {quickActions.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="group rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-4 transition hover:border-[var(--ats-primary)] hover:bg-[var(--ats-selection)]/35"
                >
                  <div className="text-sm font-semibold text-[var(--ats-text)]">{item.title}</div>
                  <div className="mt-1 text-xs leading-5 text-[var(--ats-text-muted)]">{item.body}</div>
                  <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[var(--ats-primary)]">
                    Open
                    <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" aria-hidden />
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </AccessGate>
  );
}
