"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

/** Unified executive motion tokens matching tailwind.config.js "ats-out". */
export const ATS_EASE = [0.22, 1, 0.36, 1] as const;
export const ATS_SPRING = { type: "spring" as const, damping: 28, stiffness: 360 };
export const ATS_SPRING_SNAPPY = { type: "spring" as const, damping: 30, stiffness: 460 };

/**
 * Smooth tabular-nums count-up for numeric KPI values.
 * Instantly settles when OS prefers-reduced-motion is active.
 */
export function AnimatedCount({
  value,
  durationMs = 520,
  className = "",
  suffix = "",
  prefix = "",
}: {
  value: number;
  durationMs?: number;
  className?: string;
  suffix?: string;
  prefix?: string;
}) {
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState(value);

  useEffect(() => {
    if (reduced || !Number.isFinite(value)) {
      setDisplay(value);
      return;
    }
    const startVal = 0;
    const target = value;
    const startAt = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const elapsed = now - startAt;
      const t = Math.min(1, elapsed / durationMs);
      // Cubic ease-out
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(startVal + (target - startVal) * eased));
      if (t < 1) {
        raf = window.requestAnimationFrame(tick);
      } else {
        setDisplay(target);
      }
    };

    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [value, durationMs, reduced]);

  return (
    <span className={`tabular-nums ${className}`.trim()}>
      {prefix}
      {Number.isFinite(display) ? display.toLocaleString("en-IN") : "—"}
      {suffix}
    </span>
  );
}

/**
 * GPU-composited progress / funnel bar animating via scaleX from transform-origin: left.
 */
export function AnimatedBar({
  ratio,
  barClassName = "bg-[#0f766e]",
  trackClassName = "bg-slate-100 dark:bg-slate-800",
  heightClassName = "h-2",
  delay = 0,
}: {
  ratio: number;
  barClassName?: string;
  trackClassName?: string;
  heightClassName?: string;
  delay?: number;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return (
    <div className={`w-full overflow-hidden rounded-full ${heightClassName} ${trackClassName}`}>
      <motion.div
        className={`h-full w-full origin-left rounded-full ${barClassName}`}
        initial={{ scaleX: 0 }}
        animate={{ scaleX: clamped }}
        transition={{ duration: 0.45, delay, ease: ATS_EASE }}
      />
    </div>
  );
}

/**
 * Subtle stagger container for KPI cards & worklist grids.
 */
export function StaggerGroup({
  children,
  className = "",
  staggerSec = 0.035,
}: {
  children: React.ReactNode;
  className?: string;
  staggerSec?: number;
}) {
  return (
    <motion.div
      className={className}
      initial="hidden"
      animate="visible"
      variants={{
        hidden: {},
        visible: { transition: { staggerChildren: staggerSec } },
      }}
    >
      {children}
    </motion.div>
  );
}

export function StaggerItem({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      className={className}
      variants={{
        hidden: { opacity: 0, y: 8 },
        visible: { opacity: 1, y: 0, transition: { duration: 0.28, ease: ATS_EASE } },
      }}
    >
      {children}
    </motion.div>
  );
}

/**
 * Crisp circular score gauge (SVG stroke-dashoffset draw) for Match / Offer Risk / AI scores.
 */
export function ScoreRing({
  score,
  size = 56,
  strokeWidth = 5,
  colorClassName = "text-[#0f766e]",
  label,
}: {
  score: number;
  size?: number;
  strokeWidth?: number;
  colorClassName?: string;
  label?: string;
}) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(score) ? score : 0));
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const targetOffset = c - (clamped / 100) * c;

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-slate-200 dark:text-slate-700"
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: targetOffset }}
          transition={{ duration: 0.65, ease: ATS_EASE }}
          className={colorClassName}
        />
      </svg>
      <span className="absolute text-xs font-bold tabular-nums text-[var(--ats-text)]">
        {label ?? `${Math.round(clamped)}`}
      </span>
    </div>
  );
}

/**
 * Sliding layoutId underline/pill tab bar.
 */
export function AnimatedTabs<T extends string>({
  tabs,
  active,
  onChange,
  layoutId,
  className = "",
}: {
  tabs: ReadonlyArray<{ id: T; label: React.ReactNode; count?: number }>;
  active: T;
  onChange: (id: T) => void;
  layoutId: string;
  className?: string;
}) {
  return (
    <div
      className={`inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-1 ${className}`.trim()}
      role="tablist"
    >
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(tab.id)}
            className={`relative rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              isActive ? "text-[var(--ats-text)]" : "text-[var(--ats-text-muted)] hover:text-[var(--ats-text)]"
            }`}
          >
            {isActive ? (
              <motion.span
                layoutId={layoutId}
                transition={ATS_SPRING_SNAPPY}
                className="absolute inset-0 rounded-lg bg-[var(--ats-bg-elevated)] shadow-sm ring-1 ring-[var(--ats-border)]"
                aria-hidden
              />
            ) : null}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {tab.label}
              {typeof tab.count === "number" ? (
                <span className="rounded-full bg-[var(--ats-bg-panel-strong)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--ats-text-muted)]">
                  {tab.count}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Right-edge slide-over drawer with smooth backdrop fade & slide transition.
 */
export function AnimatedDrawer({
  open,
  onClose,
  children,
  panelClassName = "max-w-lg",
  zIndexClassName = "z-[var(--ats-layer-dialog,120)]",
  ariaLabel = "Panel",
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  panelClassName?: string;
  zIndexClassName?: string;
  ariaLabel?: string;
}) {
  return (
    <AnimatePresence>
      {open ? (
        <div className={`fixed inset-0 ${zIndexClassName}`} role="dialog" aria-modal="true" aria-label={ariaLabel}>
          <motion.div
            className="absolute inset-0 bg-slate-950/45 backdrop-blur-[1px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: ATS_EASE }}
            onClick={onClose}
            aria-hidden
          />
          <motion.aside
            className={`absolute inset-y-0 right-0 flex w-full flex-col border-l border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] shadow-2xl ${panelClassName}`}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={ATS_SPRING}
          >
            {children}
          </motion.aside>
        </div>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * Subtle dark/light-aware skeleton loader block.
 */
export function SkeletonShimmer({ className = "h-4 w-full rounded-lg" }: { className?: string }) {
  return (
    <div
      className={`animate-pulse bg-gradient-to-r from-slate-200/80 via-slate-100 to-slate-200/80 dark:from-slate-800 dark:via-slate-700/70 dark:to-slate-800 ${className}`.trim()}
      aria-hidden
    />
  );
}

/**
 * Reduced-motion-safe live status indicator dot.
 */
export function LiveDot({ className = "bg-emerald-500" }: { className?: string }) {
  const reduced = useReducedMotion();
  return (
    <span className="relative inline-flex h-2 w-2 shrink-0" aria-hidden>
      {!reduced ? (
        <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-70 ${className}`} />
      ) : null}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${className}`} />
    </span>
  );
}
