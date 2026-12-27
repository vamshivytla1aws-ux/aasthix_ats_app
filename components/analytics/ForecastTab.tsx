"use client";

import React, { useMemo, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { AlertTriangle, Calendar, Clock, SlidersHorizontal, TrendingUp } from "lucide-react";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { AnimatedBar, AnimatedCount, SkeletonShimmer } from "@/components/ui/MotionPrimitives";

type BottleneckRow = {
  from_stage: string;
  to_stage: string;
  transitions: number;
  median_days: number;
  p90_days: number;
  is_bottleneck: boolean;
};

type FillDateRow = {
  job_id: number;
  job_title: string;
  open_positions: number;
  total_apps: number;
  interview_count: number;
  selected_count: number;
  estimated_days_to_fill: number;
  projected_fill_date: string;
  confidence_band: "high" | "medium" | "low";
  model_source: string;
};

type ForecastPayload = {
  overview: Array<{ key: string; points: Array<{ label: string; value: number }> }>;
  fill_dates: {
    historical_cycle_days: number | null;
    bottlenecks: BottleneckRow[];
    rows: FillDateRow[];
  };
};

export default function ForecastTab() {
  const [sourcingUplift, setSourcingUplift] = useState(0);
  const [slaMultiplier, setSlaMultiplier] = useState(1);

  const url = useMemo(
    () => `/api/intelligence/forecast?sourcing_uplift=${sourcingUplift}&sla_multiplier=${slaMultiplier}`,
    [sourcingUplift, slaMultiplier]
  );

  const { data, error, isLoading } = useSWR<ForecastPayload>(url, dashboardFetcher);

  if (error) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
        {error instanceof Error ? error.message : "Failed to load hiring forecast."}
      </div>
    );
  }

  if (isLoading && !data) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 space-y-2">
              <SkeletonShimmer className="h-3 w-28" />
              <SkeletonShimmer className="h-8 w-16" />
            </div>
          ))}
        </div>
        <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-6 space-y-3">
          <SkeletonShimmer className="h-4 w-48" />
          <SkeletonShimmer className="h-24 w-full" />
        </div>
      </div>
    );
  }

  const expectedInterviews30 =
    data?.overview?.find((s) => s.key === "expected_interviews")?.points?.find((p) => p.label === "30d")?.value ?? 0;
  const expectedSelections30 =
    data?.overview?.find((s) => s.key === "expected_selections")?.points?.find((p) => p.label === "30d")?.value ?? 0;
  const bottlenecks = data?.fill_dates?.bottlenecks ?? [];
  const maxMedian = Math.max(1, ...bottlenecks.map((b) => b.median_days));
  const rows = data?.fill_dates?.rows ?? [];

  return (
    <div className="space-y-5">
      {/* Interactive scenario controls */}
      <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ats-text)]">
            <SlidersHorizontal className="h-4 w-4 text-[#0f766e]" aria-hidden />
            Scenario Simulator
          </div>
          <button
            type="button"
            onClick={() => {
              setSourcingUplift(0);
              setSlaMultiplier(1);
            }}
            className="text-xs font-semibold text-[#0f766e] hover:underline"
          >
            Reset baseline
          </button>
        </div>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <label className="block text-xs text-[var(--ats-text-muted)]">
            <span className="flex justify-between font-medium text-[var(--ats-text)]">
              <span>Sourcing volume uplift</span>
              <span className="tabular-nums text-[#0f766e]">{sourcingUplift >= 0 ? `+${sourcingUplift}%` : `${sourcingUplift}%`}</span>
            </span>
            <input
              type="range"
              min={-25}
              max={60}
              step={5}
              value={sourcingUplift}
              onChange={(e) => setSourcingUplift(Number(e.target.value))}
              className="mt-2 w-full accent-[#0f766e]"
            />
          </label>
          <label className="block text-xs text-[var(--ats-text-muted)]">
            <span className="flex justify-between font-medium text-[var(--ats-text)]">
              <span>Process pace multiplier</span>
              <span className="tabular-nums text-[#0f766e]">{slaMultiplier.toFixed(1)}×</span>
            </span>
            <input
              type="range"
              min={0.7}
              max={1.4}
              step={0.1}
              value={slaMultiplier}
              onChange={(e) => setSlaMultiplier(Number(e.target.value))}
              className="mt-2 w-full accent-[#0f766e]"
            />
          </label>
        </div>
      </div>

      {/* KPI forecast summary */}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
            <TrendingUp className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden />
            Expected interviews (30d)
          </div>
          <div className="mt-2 text-3xl font-semibold text-[var(--ats-text)]">
            <AnimatedCount value={expectedInterviews30} />
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
            <Calendar className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden />
            Expected selections (30d)
          </div>
          <div className="mt-2 text-3xl font-semibold text-[var(--ats-text)]">
            <AnimatedCount value={expectedSelections30} />
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
            <Clock className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden />
            Median historical cycle
          </div>
          <div className="mt-2 text-3xl font-semibold text-[var(--ats-text)]">
            {data?.fill_dates?.historical_cycle_days != null ? (
              <AnimatedCount value={Math.round(data.fill_dates.historical_cycle_days)} suffix="d" />
            ) : (
              "—"
            )}
          </div>
        </div>
      </div>

      {/* Stage transition dwell bottlenecks */}
      <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-5 shadow-sm">
        <h3 className="text-sm font-semibold text-[var(--ats-text)]">Stage-transition dwell times (last 180d)</h3>
        {bottlenecks.length === 0 ? (
          <p className="mt-3 text-xs text-[var(--ats-text-muted)]">
            More stage transitions are needed in history before percentile dwell bars populate.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {bottlenecks.map((b, idx) => (
              <div key={`${b.from_stage}-${b.to_stage}`} className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ats-text)]">
                    {b.from_stage} → {b.to_stage}
                    {b.is_bottleneck ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                        <AlertTriangle className="h-2.5 w-2.5" aria-hidden /> Bottleneck
                      </span>
                    ) : null}
                  </span>
                  <span className="tabular-nums text-[var(--ats-text-muted)]">
                    Median {b.median_days}d · P90 {b.p90_days}d ({b.transitions} moves)
                  </span>
                </div>
                <AnimatedBar
                  ratio={b.median_days / maxMedian}
                  delay={idx * 0.04}
                  barClassName={b.is_bottleneck ? "bg-amber-500" : "bg-[#0f766e]"}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Projected job fill dates */}
      <div className="overflow-x-auto rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] shadow-sm">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--ats-border)] bg-[var(--ats-bg-panel)] text-[10px] uppercase tracking-wider text-[var(--ats-text-soft)]">
              <th className="px-4 py-3">Open Role</th>
              <th className="px-4 py-3">Openings</th>
              <th className="px-4 py-3">Interviews</th>
              <th className="px-4 py-3">Est. Days</th>
              <th className="px-4 py-3">Projected Fill</th>
              <th className="px-4 py-3">Confidence</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--ats-border-subtle)]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[var(--ats-text-muted)]">
                  No open roles to forecast.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.job_id} className="hover:bg-[var(--ats-bg-panel)]/70">
                  <td className="px-4 py-3 font-medium">
                    <Link href={`/jobs/${r.job_id}`} className="text-[#0f766e] hover:underline">
                      {r.job_title}
                    </Link>
                  </td>
                  <td className="px-4 py-3 tabular-nums">{r.open_positions}</td>
                  <td className="px-4 py-3 tabular-nums">{r.interview_count}</td>
                  <td className="px-4 py-3 tabular-nums font-semibold">{r.estimated_days_to_fill}d</td>
                  <td className="px-4 py-3 tabular-nums">
                    {new Date(r.projected_fill_date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={[
                        "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase",
                        r.confidence_band === "high"
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : r.confidence_band === "medium"
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                            : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
                      ].join(" ")}
                    >
                      {r.confidence_band}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
