"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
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

type PaletteItem = {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
};

type SearchApiResponse = {
  candidates?: Array<{ id: number; full_name: string; email?: string; location?: string; status?: string }>;
  jobs?: Array<{ id: number; title: string; company?: string; status?: string; location?: string }>;
  applications?: Array<{ id: number; stage?: string; candidate_name?: string; job_title?: string }>;
  clients?: Array<{ id: number; name: string; website?: string }>;
};

const QUICK_COMMANDS: PaletteItem[] = [
  { id: "nav-home", group: "Navigate", label: "Dashboard Home", subtitle: "G H", href: "/dashboard", icon: Home },
  { id: "nav-jobs", group: "Navigate", label: "Jobs & Requisitions", subtitle: "G J", href: "/jobs", icon: Briefcase },
  { id: "nav-candidates", group: "Navigate", label: "Candidates", subtitle: "G C", href: "/candidates", icon: Users },
  { id: "nav-pipeline", group: "Navigate", label: "Pipeline Kanban", subtitle: "G P", href: "/pipeline", icon: Kanban },
  { id: "nav-clients", group: "Navigate", label: "Clients", href: "/clients", icon: Building2 },
  { id: "nav-interviews", group: "Navigate", label: "Interviews", href: "/interviews", icon: Calendar },
  { id: "nav-ai-interviews", group: "Navigate", label: "AI Interviews", href: "/ai-interviews", icon: Bot },
  { id: "nav-chat", group: "Navigate", label: "Chat", subtitle: "G M", href: "/chat", icon: MessageSquare },
  { id: "nav-notes", group: "Navigate", label: "Notes", href: "/notes", icon: StickyNote },
  { id: "nav-leave", group: "HRMS", label: "Leave & Team Grid", href: "/leave", icon: Calendar },
  { id: "nav-attendance", group: "HRMS", label: "Attendance & Regularization", href: "/attendance", icon: Clock3 },
  { id: "nav-timesheet", group: "HRMS", label: "Weekly Timesheet", href: "/timesheet", icon: FileText },
  { id: "nav-org-chart", group: "HRMS", label: "Visual Org Chart", href: "/hrms/org-chart", icon: Network },
  { id: "nav-assets", group: "HRMS", label: "Asset Register", href: "/hrms/assets", icon: Briefcase },
  { id: "nav-reimbursements", group: "HRMS", label: "Reimbursements, Arrears & Loans", href: "/hrms/reimbursements", icon: FileText },
  { id: "nav-performance", group: "HRMS", label: "Performance & 360°", href: "/hrms/performance", icon: Users },
  { id: "nav-audit", group: "Admin", label: "Audit Explorer, SLA & Ops Health", href: "/admin/audit", icon: ScrollText },
  { id: "nav-settings", group: "Admin", label: "Settings", href: "/settings", icon: Settings },
  { id: "act-new-job", group: "Quick actions", label: "Create / Manage Jobs", href: "/jobs?new=1", icon: Plus },
  { id: "act-new-cand", group: "Quick actions", label: "Add / Import Candidates", href: "/candidates", icon: Plus },
];

export default function CommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [queryText, setQueryText] = useState("");
  const [results, setResults] = useState<SearchApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQueryText("");
    setResults(null);
    setActiveIndex(0);
    const id = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = queryText.trim();
    if (q.length < 2) {
      setResults(null);
      setLoading(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const data = await apiFetchJson<SearchApiResponse>(
          `/api/search?q=${encodeURIComponent(q)}&limit=5&scope=all`,
        );
        setResults(data);
        setActiveIndex(0);
      } catch {
        setResults(null);
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open, queryText]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = queryText.trim().toLowerCase();
    const matchedCommands = q
      ? QUICK_COMMANDS.filter(
          (c) =>
            c.label.toLowerCase().includes(q) ||
            c.group.toLowerCase().includes(q) ||
            c.href.toLowerCase().includes(q),
        )
      : QUICK_COMMANDS.slice(0, 12);

    const entityItems: PaletteItem[] = [];
    if (results) {
      for (const c of results.candidates || []) {
        entityItems.push({
          id: `cand-${c.id}`,
          group: "Candidates",
          label: c.full_name,
          subtitle: [c.email, c.location, c.status].filter(Boolean).join(" · "),
          href: `/candidates/${c.id}`,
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
          href: `/pipeline?application=${a.id}`,
          icon: Kanban,
        });
      }
    }
    return [...entityItems, ...matchedCommands];
  }, [queryText, results]);

  useEffect(() => {
    if (activeIndex >= items.length) setActiveIndex(Math.max(0, items.length - 1));
  }, [activeIndex, items.length]);

  if (!open) return null;

  function go(href: string) {
    onClose();
    router.push(href);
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
    <div
      className="fixed inset-0 z-[10000] flex items-start justify-center bg-slate-950/45 px-4 pt-20 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            ref={inputRef}
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Jump to a page or search candidates, jobs, clients, pipeline…"
            className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
            aria-label="Command palette search"
          />
          {loading ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : null}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-slate-500">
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
                    <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      {item.group}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => go(item.href)}
                    className={[
                      "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm transition",
                      active
                        ? "bg-indigo-50 text-indigo-900 dark:bg-indigo-500/20 dark:text-indigo-100"
                        : "text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800",
                    ].join(" ")}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="truncate font-medium">{item.label}</span>
                    </span>
                    {item.subtitle ? (
                      <span className="shrink-0 truncate max-w-[45%] text-xs text-slate-400">
                        {item.subtitle}
                      </span>
                    ) : null}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-4 py-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/80">
          <span>↑↓ Navigate · Enter Open · Esc Close</span>
          <span>Shortcuts: ? Help · G H/J/C/P/M</span>
        </div>
      </div>
    </div>
  );
}
