"use client";

import React from "react";
import { AlertCircle, CheckCircle2, Clock, MinusCircle } from "lucide-react";

type ExpiryTone = "active" | "warning" | "critical" | "expired" | "unknown";

function formatAgreementEnd(iso: string | null | undefined): string {
  if (!iso) return "No dates";
  const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(t)) return "No dates";
  return new Intl.DateTimeFormat("en-IN", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(t));
}

function resolveExpiryTone(row: {
  agreement_enabled?: boolean | null;
  invoice_agreement?: boolean | null;
  agreement_days_left?: number | null;
  agreement_status?: string | null;
}): ExpiryTone {
  const status = String(row?.agreement_status || "").toLowerCase();
  if (status === "expired") return "expired";
  if (status === "critical") return "critical";
  if (status === "warning") return "warning";
  if (status === "active") return "active";
  if (status === "unknown") return "unknown";

  const days = row?.agreement_days_left;
  if (typeof days !== "number" || !Number.isFinite(days)) return "unknown";
  if (days < 0) return "expired";
  if (days <= 7) return "critical";
  if (days <= 30) return "warning";
  return "active";
}

function primaryPillLabel(tone: ExpiryTone, days: number | null): string {
  if (tone === "unknown") return "No dates";
  if (days === null) {
    if (tone === "expired") return "Expired";
    if (tone === "critical") return "Renew urgently";
    if (tone === "warning") return "Renew soon";
    return "Active";
  }
  if (days < 0) return `Expired ${Math.abs(days)}d ago`;
  if (days === 0) return "Ends today";
  if (tone === "critical" || tone === "warning") return `Renew in ${days}d`;
  return `Active · ${days}d left`;
}

const TONE_CLASSES: Record<ExpiryTone, string> = {
  active:
    "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200",
  warning:
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200",
  critical:
    "border-orange-300 bg-orange-50 text-orange-900 dark:border-orange-800/70 dark:bg-orange-950/50 dark:text-orange-200",
  expired:
    "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200",
  unknown:
    "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

export default function AgreementExpiryCell({
  row,
}: {
  row: {
    agreement_enabled?: boolean | null;
    invoice_agreement?: boolean | null;
    agreement_end_date?: string | null;
    agreement_days_left?: number | null;
    agreement_status?: string | null;
  };
}) {
  const days =
    typeof row?.agreement_days_left === "number" && Number.isFinite(row.agreement_days_left)
      ? Math.round(row.agreement_days_left)
      : null;
  const tone = resolveExpiryTone(row);
  const label = primaryPillLabel(tone, days);
  const dateLine = tone === "unknown" ? null : formatAgreementEnd(row?.agreement_end_date);

  const Icon =
    tone === "active"
      ? CheckCircle2
      : tone === "expired" || tone === "critical"
        ? AlertCircle
        : tone === "warning"
          ? Clock
          : MinusCircle;

  return (
    <div className="inline-flex flex-col items-start gap-1">
      <span
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE_CLASSES[tone]}`}
      >
        <Icon className="h-3 w-3 shrink-0" />
        {label}
      </span>
      {dateLine ? (
        <span className="pl-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
          Ends {dateLine}
        </span>
      ) : null}
    </div>
  );
}
