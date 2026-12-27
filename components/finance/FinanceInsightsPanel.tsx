"use client";

import React from "react";
import Link from "next/link";
import useSWR from "swr";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CalendarClock, TrendingUp } from "lucide-react";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { AnimatedCount, SkeletonShimmer } from "@/components/ui/MotionPrimitives";

type AgingBucket = {
  bucket: "Current" | "1-30d" | "31-60d" | "61+d";
  amount_minor: string;
  amount_rupees: number;
  count: number;
};

type FinanceInsights = {
  as_of: string;
  receivable_aging: AgingBucket[];
  total_outstanding_minor: string;
  total_outstanding_rupees: number;
  unbilled_selected_hires: number;
  upcoming_renewals_45d: Array<{ id: number; name: string; agreement_end_date: string }>;
};

const BUCKET_COLORS: Record<AgingBucket["bucket"], string> = {
  Current: "#0f766e",
  "1-30d": "#f59e0b",
  "31-60d": "#f97316",
  "61+d": "#dc2626",
};

export default function FinanceInsightsPanel() {
  const { data, isLoading, error } = useSWR<{ insights: FinanceInsights }>(
    "/api/finance/insights",
    dashboardFetcher,
    { revalidateOnFocus: false }
  );

  if (error) return null;
  if (isLoading && !data) {
    return (
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 space-y-2">
            <SkeletonShimmer className="h-3 w-28" />
            <SkeletonShimmer className="h-7 w-20" />
          </div>
        ))}
      </div>
    );
  }

  const insights = data?.insights;
  if (!insights) return null;

  return (
    <div className="mb-5 space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 shadow-sm">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
            <TrendingUp className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden />
            Open receivables
          </div>
          <div className="mt-1.5 text-2xl font-semibold text-[var(--ats-text)]">
            <AnimatedCount value={Math.round(insights.total_outstanding_rupees)} prefix="₹" />
          </div>
        </div>
        <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 shadow-sm">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-hidden />
            Unbilled Selected hires
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold text-[var(--ats-text)]">
              <AnimatedCount value={insights.unbilled_selected_hires} />
            </span>
            {insights.unbilled_selected_hires > 0 ? (
              <Link href="/clients" className="text-xs font-semibold text-[#0f766e] hover:underline">
                Review fees →
              </Link>
            ) : null}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 shadow-sm">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
            <CalendarClock className="h-3.5 w-3.5 text-sky-600" aria-hidden />
            Client renewals (45d)
          </div>
          <div className="mt-1.5 text-2xl font-semibold text-[var(--ats-text)]">
            <AnimatedCount value={insights.upcoming_renewals_45d.length} />
          </div>
          {insights.upcoming_renewals_45d.length > 0 ? (
            <p className="mt-1 truncate text-[11px] text-[var(--ats-text-muted)]">
              Next: {insights.upcoming_renewals_45d[0].name} ({insights.upcoming_renewals_45d[0].agreement_end_date})
            </p>
          ) : null}
        </div>
      </div>

      {insights.total_outstanding_rupees > 0 ? (
        <div className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] p-4 shadow-sm">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
            Receivable aging (₹)
          </h3>
          <div className="mt-3 h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={insights.receivable_aging} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(value: unknown) => [`₹${Number(value || 0).toLocaleString("en-IN")}`, "Outstanding"]}
                />
                <Bar dataKey="amount_rupees" radius={[6, 6, 0, 0]} isAnimationActive>
                  {insights.receivable_aging.map((b) => (
                    <Cell key={b.bucket} fill={BUCKET_COLORS[b.bucket]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      ) : null}
    </div>
  );
}
