"use client";

import React, { useEffect } from "react";
import { motion } from "framer-motion";
import { ATS_EASE } from "@/components/ui/MotionPrimitives";

export type ToastTone = "success" | "partial" | "blocked" | "error" | "info";

export default function Toast({
  message,
  variant = "success",
  onClose,
  autoHideMs = 2500,
  requestId,
  detail,
  actionLabel,
  onAction,
}: {
  message: string;
  variant?: ToastTone;
  onClose: () => void;
  autoHideMs?: number;
  /** Shown in monospace for support correlation (from ApiError.requestId). */
  requestId?: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  useEffect(() => {
    const t = window.setTimeout(onClose, autoHideMs);
    return () => window.clearTimeout(t);
  }, [autoHideMs, onClose]);

  const styles =
    variant === "success"
      ? "border-emerald-200 text-emerald-800 bg-white dark:border-emerald-800/70 dark:text-emerald-200 dark:bg-slate-900"
      : variant === "partial"
        ? "border-amber-200 text-amber-800 bg-white dark:border-amber-800/70 dark:text-amber-200 dark:bg-slate-900"
        : variant === "blocked" || variant === "error"
          ? "border-rose-200 text-rose-800 bg-white dark:border-rose-800/70 dark:text-rose-200 dark:bg-slate-900"
          : "border-sky-200 text-sky-800 bg-white dark:border-sky-800/70 dark:text-sky-200 dark:bg-slate-900";

  const barColor =
    variant === "success"
      ? "bg-emerald-500"
      : variant === "partial"
        ? "bg-amber-500"
        : variant === "blocked" || variant === "error"
          ? "bg-rose-500"
          : "bg-sky-500";

  return (
    <div className="pointer-events-none fixed right-4 top-4 z-[var(--ats-layer-notification)] max-w-sm sm:max-w-md" aria-live="polite">
      <motion.div
        initial={{ opacity: 0, x: 24, scale: 0.96 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        transition={{ duration: 0.22, ease: ATS_EASE }}
        className={["pointer-events-auto relative overflow-hidden rounded-2xl border px-4 py-2.5 shadow-lg text-sm", styles].join(" ")}
      >
        <div className="flex items-start justify-between gap-3">
          <div>{message}</div>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-1 text-xs font-semibold opacity-80 transition hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-current/40"
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
        {detail ? <div className="mt-1 text-xs opacity-90">{detail}</div> : null}
        {actionLabel && onAction ? (
          <div className="mt-2">
            <button
              type="button"
              onClick={onAction}
              className="rounded-lg border border-current/30 bg-white px-2.5 py-1 text-xs font-semibold transition hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              {actionLabel}
            </button>
          </div>
        ) : null}
        {requestId ? (
          <div className="mt-1.5 border-t border-current/10 pt-1.5 text-[10px] font-mono opacity-80" title="Reference for support">
            Ref: {requestId}
          </div>
        ) : null}
        <motion.div
          className={`absolute inset-x-0 bottom-0 h-[2px] origin-left opacity-70 ${barColor}`}
          initial={{ scaleX: 1 }}
          animate={{ scaleX: 0 }}
          transition={{ duration: Math.max(0.2, autoHideMs / 1000), ease: "linear" }}
          aria-hidden
        />
      </motion.div>
    </div>
  );
}
