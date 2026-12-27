"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useRouter } from "next/navigation";
import { ATS_EASE, ATS_SPRING_SNAPPY } from "@/components/ui/MotionPrimitives";
import {
  Briefcase,
  Building2,
  Calendar,
  FileText,
  Home,
  MessageSquare,
  Network,
  Plus,
  ScrollText,
  Search,
  Settings,
  StickyNote,
  Users,
  X,
  Loader2,
  Kanban,
  Clock3,
  Bot,
} from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { isNavItemVisible } from "@/lib/dashboardNavConfig";

type PaletteItem = {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  href: string;
  permissionKey?: string;
  icon: React.ComponentType<{ className?: string }>;
};

type SearchApiResponse = {
  candidates?: Array<{ id: number; full_name: string; email?: string; location?: string; status?: string; latest_application_id?: number | null }>;
  jobs?: Array<{ id: number; title: string; company?: string; status?: string; location?: string }>;
  applications?: Array<{ id: number; stage?: string; candidate_id?: number; candidate_name?: string; job_title?: string }>;
  clients?: Array<{ id: number; name: string; website?: string }>;
};

const QUICK_COMMANDS: PaletteItem[] = [
  { id: "nav-home", group: "Navigate", label: "Dashboard Home", subtitle: "G H", href: "/dashboard", permissionKey: "dashboard.view", icon: Home },
  { id: "nav-jobs", group: "Navigate", label: "Jobs & Requisitions", subtitle: "G J", href: "/jobs", permissionKey: "jobs.view", icon: Briefcase },
  { id: "nav-candidates", group: "Navigate", label: "Candidates", subtitle: "G C", href: "/candidates", permissionKey: "candidates.view", icon: Users },
  { id: "nav-pipeline", group: "Navigate", label: "Pipeline Kanban", subtitle: "G P", href: "/pipeline", permissionKey: "pipeline.view", icon: Kanban },
  { id: "nav-clients", group: "Navigate", label: "Clients", href: "/clients", permissionKey: "vendors.view", icon: Building2 },
  { id: "nav-interviews", group: "Navigate", label: "Interviews", href: "/interviews", permissionKey: "interviews.view", icon: Calendar },
  { id: "nav-ai-interviews", group: "Navigate", label: "AI Interviews", href: "/ai-interviews", permissionKey: "ai_interviews.view", icon: Bot },
  { id: "nav-chat", group: "Navigate", label: "Chat", subtitle: "G M", href: "/chat", permissionKey: "chat.view", icon: MessageSquare },
  { id: "nav-notes", group: "Navigate", label: "Notes", href: "/notes", permissionKey: "pipeline.view", icon: StickyNote },
  { id: "nav-leave", group: "HRMS", label: "Leave & Team Grid", href: "/leave", permissionKey: "leave.view_self", icon: Calendar },
  { id: "nav-attendance", group: "HRMS", label: "Attendance & Regularization", href: "/attendance", permissionKey: "attendance.view_self", icon: Clock3 },
  { id: "nav-timesheet", group: "HRMS", label: "Weekly Timesheet", href: "/timesheet", permissionKey: "timesheet.view_self", icon: FileText },
  { id: "nav-org-chart", group: "HRMS", label: "Visual Org Chart", href: "/hrms/org-chart", permissionKey: "employee_directory.view_self", icon: Network },
  { id: "nav-assets", group: "HRMS", label: "Asset Register", href: "/hrms/assets", permissionKey: "employee_directory.view_self", icon: Briefcase },
  { id: "nav-reimbursements", group: "HRMS", label: "Claims & Loans", href: "/hrms/reimbursements", permissionKey: "leave.view_self", icon: FileText },
  { id: "nav-performance", group: "HRMS", label: "Performance & 360°", href: "/hrms/performance", permissionKey: "performance.view_all", icon: Users },
  { id: "nav-audit", group: "Admin", label: "Audit Explorer, SLA & Ops Health", href: "/admin/audit", permissionKey: "access_control.manage", icon: ScrollText },
  { id: "nav-settings", group: "Admin", label: "Settings", href: "/settings", permissionKey: "settings.view", icon: Settings },
  { id: "act-new-job", group: "Quick actions", label: "Create Job", href: "/jobs?new=1", permissionKey: "jobs.manage", icon: Plus },
  { id: "act-new-cand", group: "Quick actions", label: "Add / Import Candidates", href: "/candidates", permissionKey: "candidates.manage", icon: Plus },
];

export default function CommandPalette({
  open,
  onClose,
  role = "user",
  permissions = {},
}: {
  open: boolean;
  onClose: () => void;
  role?: string;
  permissions?: Record<string, boolean>;
}) {
  const router = useRouter();
  const [queryText, setQueryText] = useState("");
  const [results, setResults] = useState<SearchApiResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      if (previousFocusRef.current) {
        previousFocusRef.current.focus();
        previousFocusRef.current = null;
      }
      return;
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQueryText("");
    setResults(null);
    setSearchError(null);
    setActiveIndex(0);
    const id = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = queryText.trim();
    if (q.length < 2) {
      abortRef.current?.abort();
      seqRef.current += 1;
      setResults(null);
      setSearchError(null);
      setLoading(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++seqRef.current;
      setLoading(true);
      setSearchError(null);
      try {
        const data = await apiFetchJson<SearchApiResponse>(
          `/api/search?q=${encodeURIComponent(q)}&limit=5&scope=all`,
          { signal: controller.signal, redirectOnUnauthorized: false },
        );
        if (seq !== seqRef.current) return;
        setResults(data);
        setActiveIndex(0);
      } catch (err: unknown) {
        if (controller.signal.aborted || seq !== seqRef.current) return;
        setResults(null);
        setSearchError(err instanceof Error ? err.message : "Search failed.");
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open, queryText]);

  const allowedCommands = useMemo(
    () => QUICK_COMMANDS.filter((c) => isNavItemVisible(c, role, permissions)),
    [role, permissions],
  );

  const items = useMemo<PaletteItem[]>(() => {
    const q = queryText.trim().toLowerCase();
    const matchedCommands = q
      ? allowedCommands.filter(
          (c) =>
            c.label.toLowerCase().includes(q) ||
            c.group.toLowerCase().includes(q) ||
            c.href.toLowerCase().includes(q),
        )
      : allowedCommands.slice(0, 12);

    const entityItems: PaletteItem[] = [];
    if (results) {
      for (const c of results.candidates || []) {
        entityItems.push({
          id: `cand-${c.id}`,
          group: "Candidates",
          label: c.full_name,
          subtitle: [c.email, c.location, c.status].filter(Boolean).join(" · "),
          href: c.latest_application_id != null ? `/candidates/${c.id}?application=${c.latest_application_id}` : `/candidates/${c.id}`,
          icon: Users,
        });
      }
      for (const j of results.jobs || []) {
        entityItems.push({
          id: `job-${j.id}`,
          group: "Jobs",
          label: j.title,
          subtitle: [j.company, j.location, j.status].filter(Boolean).join(" · "),
          href: `/jobs/${j.id}`,
          icon: Briefcase,
        });
      }
      for (const cl of results.clients || []) {
        entityItems.push({
          id: `client-${cl.id}`,
          group: "Clients",
          label: cl.name,
          subtitle: cl.website || "Client record",
          href: `/clients/${cl.id}`,
          icon: Building2,
        });
      }
      for (const a of results.applications || []) {
        entityItems.push({
          id: `app-${a.id}`,
          group: "Pipeline",
          label: `${a.candidate_name || "Candidate"} — ${a.job_title || "Job"}`,
          subtitle: a.stage || "Application",
          href: a.candidate_id ? `/candidates/${a.candidate_id}?application=${a.id}` : `/pipeline?application=${a.id}`,
          icon: Kanban,
        });
      }
    }
    return [...entityItems, ...matchedCommands];
  }, [queryText, results, allowedCommands]);

  useEffect(() => {
    if (activeIndex >= items.length) setActiveIndex(Math.max(0, items.length - 1));
  }, [activeIndex, items.length]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  function go(href: string) {
    onClose();
    router.push(href);
  }

  function handleDialogKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Tab" && dialogRef.current) {
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (items.length ? (prev + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter" && items[activeIndex]) {
      e.preventDefault();
      go(items[activeIndex].href);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[150] flex items-start justify-center bg-slate-950/45 px-4 pt-20 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: ATS_EASE }}
          onKeyDown={handleDialogKeyDown}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            ref={dialogRef}
            initial={{ opacity: 0, y: -12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.97 }}
            transition={{ duration: 0.18, ease: ATS_EASE }}
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] shadow-2xl"
          >
        <div className="flex items-center gap-2 border-b border-[var(--ats-border)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--ats-text-soft)]" aria-hidden />
          <input
            ref={inputRef}
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Jump to a page or search candidates, jobs, clients, pipeline…"
            className="w-full bg-transparent text-sm text-[var(--ats-text)] outline-none placeholder:text-[var(--ats-text-soft)]"
            aria-label="Command palette search"
          />
          {loading ? <Loader2 className="h-4 w-4 animate-spin text-[var(--ats-text-soft)]" aria-hidden /> : null}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--ats-text-muted)] hover:bg-[var(--ats-bg-panel)]"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2">
          {searchError ? (
            <div role="alert" className="mb-2 rounded-lg border border-[color:rgb(182_65_79_/_0.3)] bg-[color:rgb(182_65_79_/_0.08)] px-3 py-2 text-xs text-[var(--ats-danger)]">
              {searchError}
            </div>
          ) : null}
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-[var(--ats-text-muted)]">
              No matching pages or records.
            </div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIndex;
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              return (
                <React.Fragment key={item.id}>
                  {prevGroup !== item.group ? (
                    <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--ats-text-soft)]">
                      {item.group}
                    </div>
                  ) : null}
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => go(item.href)}
                    className={[
                      "relative flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors",
                      active
                        ? "text-[var(--ats-primary)]"
                        : "text-[var(--ats-text)] hover:bg-[var(--ats-bg-panel)]",
                    ].join(" ")}
                  >
                    {active ? (
                      <motion.span
                        layoutId="cmd-active-row"
                        transition={ATS_SPRING_SNAPPY}
                        className="absolute inset-0 rounded-xl bg-[var(--ats-selection)]"
                        aria-hidden
                      />
                    ) : null}
                    <span className="relative z-10 flex min-w-0 items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0 text-[var(--ats-text-soft)]" />
                      <span className="truncate font-medium">{item.label}</span>
                    </span>
                    {item.subtitle ? (
                      <span className="relative z-10 max-w-[45%] shrink-0 truncate text-xs text-[var(--ats-text-soft)]">
                        {item.subtitle}
                      </span>
                    ) : null}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ats-border-subtle)] bg-[var(--ats-bg-panel)] px-4 py-2 text-[11px] text-[var(--ats-text-muted)]">
          <span>↑↓ Navigate · Enter Open · Esc Close</span>
          <span>Shortcuts: ? Help · G H/J/C/P/M</span>
        </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
