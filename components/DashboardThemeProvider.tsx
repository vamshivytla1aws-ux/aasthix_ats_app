"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { MotionConfig } from "framer-motion";
import {
  DASHBOARD_THEME_STORAGE_KEY,
  dashboardThemeLabel,
  normalizeDashboardThemeMode,
  resolveDashboardThemeIsDark,
  type DashboardThemeMode,
} from "@/lib/dashboardTheme";

type Ctx = {
  mode: DashboardThemeMode;
  effectiveDark: boolean;
  setMode: (next: DashboardThemeMode) => void;
  cycleTheme: () => void;
  label: string;
};

const DashboardThemeContext = createContext<Ctx | null>(null);

export function useDashboardTheme(): Ctx {
  const c = useContext(DashboardThemeContext);
  if (!c) {
    throw new Error("useDashboardTheme must be used inside DashboardThemeProvider");
  }
  return c;
}

export function useDashboardThemeOptional(): Ctx | null {
  return useContext(DashboardThemeContext);
}

function applyThemeToDom(isDark: boolean) {
  const root = document.documentElement;
  const body = document.body;
  root.classList.toggle("dark", isDark);
  root.dataset.theme = isDark ? "dark" : "light";
  if (body) {
    body.dataset.theme = isDark ? "dark" : "light";
  }
}

export function DashboardThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<DashboardThemeMode>("light");
  const [prefersDark, setPrefersDark] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let saved: DashboardThemeMode = "light";
    try {
      saved = normalizeDashboardThemeMode(window.localStorage.getItem(DASHBOARD_THEME_STORAGE_KEY));
    } catch {
      saved = "light";
    }
    const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    const systemDark = Boolean(mq?.matches);
    setModeState(saved);
    setPrefersDark(systemDark);
    setHydrated(true);
    applyThemeToDom(resolveDashboardThemeIsDark(saved, systemDark));
  }, []);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  const effectiveDark = useMemo(
    () => resolveDashboardThemeIsDark(mode, prefersDark),
    [mode, prefersDark]
  );

  useEffect(() => {
    if (!hydrated) return;
    applyThemeToDom(effectiveDark);
    try {
      window.localStorage.setItem(DASHBOARD_THEME_STORAGE_KEY, mode);
    } catch {
      // ignore storage quota / privacy mode errors
    }
  }, [effectiveDark, mode, hydrated]);

  // Cross-tab sync
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== DASHBOARD_THEME_STORAGE_KEY) return;
      setModeState(normalizeDashboardThemeMode(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setMode = useCallback((next: DashboardThemeMode) => {
    setModeState(next);
  }, []);

  const cycleTheme = useCallback(() => {
    setModeState((prev) => (prev === "light" ? "dark" : prev === "dark" ? "auto" : "light"));
  }, []);

  const value = useMemo(
    () => ({
      mode,
      effectiveDark,
      setMode,
      cycleTheme,
      label: dashboardThemeLabel(mode),
    }),
    [mode, effectiveDark, setMode, cycleTheme]
  );

  return (
    <DashboardThemeContext.Provider value={value}>
      <MotionConfig reducedMotion="user">
        <div
          className="dashboard-root flex min-h-screen flex-col overflow-x-hidden bg-[var(--ats-bg-page)] text-[var(--ats-text)] transition-colors duration-200"
          suppressHydrationWarning
        >
          {children}
        </div>
      </MotionConfig>
    </DashboardThemeContext.Provider>
  );
}
