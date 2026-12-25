"use client";

import React from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useDashboardThemeOptional } from "@/components/DashboardThemeProvider";

export default function ThemeToggleButton({
  variant = "surface",
  showLabel = false,
  className = "",
}: {
  variant?: "shell" | "surface" | "menu";
  showLabel?: boolean;
  className?: string;
}) {
  const theme = useDashboardThemeOptional();
  if (!theme) return null;

  const { mode, effectiveDark, cycleTheme, label } = theme;
  const Icon = mode === "auto" ? Monitor : effectiveDark ? Moon : Sun;
  const nextTitle =
    mode === "light"
      ? "Light mode — click to switch to Dark"
      : mode === "dark"
      ? "Dark mode — click to switch to System"
      : "System theme — click to switch to Light";

  if (variant === "menu") {
    return (
      <button
        type="button"
        onClick={cycleTheme}
        title={nextTitle}
        aria-label={nextTitle}
        className={`flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800 ${className}`.trim()}
      >
        <span className="flex items-center gap-3">
          <span className="text-slate-400 dark:text-slate-400">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
          <span>Theme</span>
        </span>
        <span className="rounded-md border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ats-text-muted)]">
          {mode === "auto" ? "System" : mode === "dark" ? "Dark" : "Light"}
        </span>
      </button>
    );
  }

  const base =
    variant === "shell"
      ? "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/30 bg-white/15 px-2.5 py-2 text-white transition hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      : "inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-2 text-[var(--ats-text-muted)] transition hover:border-[var(--ats-border-strong)] hover:bg-[var(--ats-bg-panel)] hover:text-[var(--ats-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ats-focus)]";

  return (
    <button
      type="button"
      onClick={cycleTheme}
      title={nextTitle}
      aria-label={nextTitle}
      className={`${base} ${className}`.trim()}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {showLabel ? <span className="text-xs font-semibold">{label}</span> : null}
    </button>
  );
}
