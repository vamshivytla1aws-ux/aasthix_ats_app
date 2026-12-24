"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BellRing, ExternalLink, Loader2, X } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { apiFetchJson } from "@/lib/apiClient";
import { isNavItemVisible } from "@/lib/dashboardNavConfig";
import { useAuthSession } from "@/lib/useAuthSession";

type AlertRow = {
  id: number;
  type: string;
  message: string;
  created_at: string;
  status: "unread" | "read" | "expired";
  expires_at: string | null;
  candidate_id?: number | null;
};

function normalizeAlertId(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeRows(rows: AlertRow[]): AlertRow[] {
  return (rows || []).map((alert) => {
    const id = normalizeAlertId(alert.id);
    const candidateId = normalizeAlertId(alert.candidate_id);
    const base = { ...alert, candidate_id: candidateId };
    return id != null ? { ...base, id } : base;
  });
}

function formatTime(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "--";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

function toneForType(type: string) {
  const key = String(type || "").toLowerCase();
  if (key.includes("reject") || key.includes("risk") || key.includes("expired")) {
    return "border-[color:rgb(182_65_79_/_0.25)] bg-[color:rgb(182_65_79_/_0.08)] text-[var(--ats-danger)]";
  }
  if (key.includes("interview") || key.includes("renewal") || key.includes("approval")) {
    return "border-[color:rgb(169_104_19_/_0.28)] bg-[color:rgb(169_104_19_/_0.08)] text-[var(--ats-warning)]";
  }
  return "border-[color:rgb(15_118_110_/_0.25)] bg-[var(--ats-selection)] text-[var(--ats-primary)]";
}

export default function AlertBell({ variant = "default" }: { variant?: "default" | "shell" }) {
  const { data: me } = useAuthSession();
  const allowed = Boolean(
    me &&
      isNavItemVisible(
        { permissionKey: "alerts.view" },
        (me.user?.role || "user").toLowerCase(),
        me.permissions || {},
      ),
  );

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [dismissingIds, setDismissingIds] = useState<number[]>([]);
  const [dismissedIds, setDismissedIds] = useState<number[]>([]);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const errorCountRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeAlerts = useMemo(
    () =>
      alerts.filter((alert) => {
        const notExpired = !alert.expires_at || new Date(alert.expires_at).getTime() > nowTick;
        return alert.status === "unread" && notExpired;
      }),
    [alerts, nowTick],
  );

  const visibleAlerts = useMemo(
    () =>
      activeAlerts
        .filter((alert) => {
          const normalizedId = normalizeAlertId(alert.id);
          return normalizedId != null && !dismissedIds.includes(normalizedId);
        })
        .slice(0, 10),
    [activeAlerts, dismissedIds],
  );

  const visibleCount = activeAlerts.filter((alert) => {
    const normalizedId = normalizeAlertId(alert.id);
    return normalizedId != null && !dismissedIds.includes(normalizedId);
  }).length;
  const alertCount = unreadCount !== null ? Math.max(0, unreadCount) : visibleCount;

  const load = useCallback(async (forceRefresh = false) => {
    if (!allowed) return;
    setLoading(true);
    try {
      const data = await apiFetchJson<{ alerts: AlertRow[]; unreadCount?: number }>(
        forceRefresh ? "/api/alerts?refresh=1" : "/api/alerts",
        { redirectOnUnauthorized: false },
      );
      const next = normalizeRows(data.alerts || []);
      setAlerts(next);
      setUnreadCount(typeof data.unreadCount === "number" ? data.unreadCount : null);
      setLoadError(null);
      setNowTick(Date.now());
      errorCountRef.current = 0;
      setDismissedIds((prev) =>
        prev.filter((dismissedId) => next.some((alert) => normalizeAlertId(alert.id) === dismissedId)),
      );
    } catch {
      errorCountRef.current = Math.min(errorCountRef.current + 1, 4);
      setLoadError("Could not load alerts.");
    } finally {
      setLoading(false);
    }
  }, [allowed]);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    const scheduleNext = () => {
      if (cancelled) return;
      const delay = Math.min(60_000 * Math.pow(2, errorCountRef.current), 300_000);
      timerRef.current = setTimeout(async () => {
        if (!cancelled && (typeof document === "undefined" || !document.hidden)) {
          await load(false);
        }
        scheduleNext();
      }, delay);
    };
    void load(false).then(scheduleNext);
    const tickTimer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      window.clearInterval(tickTimer);
    };
  }, [allowed, load]);

  useEffect(() => {
    function onDocMouseDown(e: MouseEvent) {
      if (!open) return;
      const el = dropdownRef.current;
      if (!el) return;
      if (e.target instanceof Node && !el.contains(e.target)) setOpen(false);
    }
    function onDocKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onDocKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onDocKeyDown);
    };
  }, [open]);

  async function markAsRead(rawId: unknown) {
    const id = normalizeAlertId(rawId);
    if (id == null) return;
    setDismissingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    try {
      await apiFetchJson("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      setAlerts((prev) =>
        prev.map((alert) => (normalizeAlertId(alert.id) === id ? { ...alert, status: "read" } : alert)),
      );
      setUnreadCount((prev) => (prev === null ? null : Math.max(0, prev - 1)));
    } catch {
      setDismissedIds((prev) => prev.filter((x) => x !== id));
      setLoadError("Could not mark alert as read.");
    } finally {
      setDismissingIds((prev) => prev.filter((x) => x !== id));
    }
  }

  async function markAllAsRead() {
    setMarkingAll(true);
    try {
      await apiFetchJson("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mark_all: true }),
      });
      setAlerts((prev) => prev.map((alert) => ({ ...alert, status: "read" })));
      setUnreadCount(0);
      setLoadError(null);
    } catch {
      setLoadError("Could not mark all alerts as read.");
    } finally {
      setMarkingAll(false);
    }
  }

  async function handleRemove(rawId: unknown) {
    const id = normalizeAlertId(rawId);
    if (id == null) return;
    setDismissedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    await markAsRead(id);
  }

  if (!allowed) return null;

  const triggerClassName =
    variant === "shell"
      ? "relative inline-flex items-center justify-center rounded-xl border border-white/20 bg-white/10 p-2.5 text-white shadow-sm backdrop-blur-sm transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35"
      : "relative inline-flex items-center justify-center rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-2.5 text-[var(--ats-text)] shadow-[var(--ats-shadow-sm)] transition hover:border-[var(--ats-border-strong)] hover:bg-[var(--ats-bg-panel-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ats-focus)]";

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void load(false);
        }}
        className={triggerClassName}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={alertCount > 0 ? `Alerts (${alertCount} unread)` : "Alerts"}
      >
        <BellRing className="h-4 w-4" aria-hidden />
        {alertCount > 0 ? (
          <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-[var(--ats-danger)] px-1.5 py-0.5 text-[10px] font-semibold text-white">
            {alertCount}
          </span>
        ) : null}
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="absolute right-0 top-12 z-50 w-[25rem] max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] shadow-[var(--ats-shadow-md)]"
          >
            <div className="border-b border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--ats-text-soft)]">
                    Notification center
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[var(--ats-text)]">
                    {alertCount > 0 ? `${alertCount} active alerts` : "All clear"}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {alertCount > 0 ? (
                    <button
                      type="button"
                      disabled={markingAll}
                      onClick={() => void markAllAsRead()}
                      className="rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ats-text)] transition hover:bg-[var(--ats-bg-panel-strong)] disabled:opacity-50"
                    >
                      {markingAll ? "Marking…" : "Mark all read"}
                    </button>
                  ) : null}
                  {loading ? <Loader2 className="h-4 w-4 animate-spin text-[var(--ats-text-soft)]" aria-hidden /> : null}
                </div>
              </div>
            </div>

            <div className="max-h-[26rem] overflow-y-auto p-3">
              {loadError ? (
                <div role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[color:rgb(182_65_79_/_0.3)] bg-[color:rgb(182_65_79_/_0.08)] px-3 py-2 text-xs text-[var(--ats-danger)]">
                  <span>{loadError}</span>
                  <button type="button" onClick={() => void load(true)} className="font-semibold underline">
                    Retry
                  </button>
                </div>
              ) : null}
              {visibleAlerts.length === 0 && !loading && !loadError ? (
                <div className="rounded-2xl border border-dashed border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-4 py-6 text-center">
                  <div className="text-sm font-semibold text-[var(--ats-text)]">No active alerts</div>
                  <div className="mt-1 text-xs text-[var(--ats-text-muted)]">
                    Delivery exceptions, public applications, and reminders will appear here.
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <AnimatePresence initial={false}>
                    {visibleAlerts.map((alert) => {
                      const rowId = normalizeAlertId(alert.id);
                      const busy = rowId != null && dismissingIds.includes(rowId);
                      return (
                        <motion.div
                          key={rowId ?? String(alert.message)}
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -8 }}
                          transition={{ duration: 0.18 }}
                          className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] ${toneForType(alert.type)}`}
                                >
                                  {String(alert.type || "alert").replaceAll("_", " ")}
                                </span>
                                <span className="text-[11px] text-[var(--ats-text-soft)]">{formatTime(alert.created_at)}</span>
                              </div>
                              <div className="mt-2 text-sm font-medium leading-6 text-[var(--ats-text)]">{alert.message}</div>
                              {alert.candidate_id != null && alert.candidate_id > 0 ? (
                                <div className="mt-3">
                                  <Link
                                    href={`/candidates/${alert.candidate_id}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 rounded-full border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ats-primary)] transition hover:border-[var(--ats-primary)] hover:bg-[var(--ats-selection)]"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    Open profile
                                    <ExternalLink className="h-3 w-3" aria-hidden />
                                  </Link>
                                </div>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                void handleRemove(alert.id);
                              }}
                              disabled={busy}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] text-[var(--ats-text-muted)] transition hover:border-[var(--ats-border-strong)] hover:text-[var(--ats-text)] disabled:opacity-50"
                              title="Dismiss alert"
                              aria-label="Dismiss alert"
                            >
                              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <X className="h-3.5 w-3.5" aria-hidden />}
                            </button>
                          </div>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                </div>
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
