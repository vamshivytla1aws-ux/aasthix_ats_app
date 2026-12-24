"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Search, User, Briefcase, FileText, Building2, X, Loader2, Clock } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";

type Props = { variant?: "shell" | "panel" };

type CandidateResult = {
  id: number;
  full_name: string;
  email: string;
  location: string;
  status: string;
  latest_application_id?: number | null;
};
type JobResult = { id: number; title: string; company: string; status: string; location: string };
type AppResult = {
  id: number;
  stage: string;
  candidate_name: string;
  candidate_id: number;
  job_title: string;
  job_id: number;
};
type ClientResult = { id: number; name: string; website?: string | null; agreement_enabled?: boolean };
type SearchResults = {
  candidates: CandidateResult[];
  jobs: JobResult[];
  applications: AppResult[];
  clients: ClientResult[];
};

type RecentEntry = {
  kind: "candidate" | "job" | "application" | "client";
  href: string;
  primary: string;
  secondary?: string;
  at: string;
};

type FlatOption = {
  key: string;
  href: string;
  recent: Omit<RecentEntry, "at">;
};

export const GLOBAL_SEARCH_RECENT_KEY = "ats:global-search-recent";
const RECENT_MAX = 12;

export function clearGlobalSearchRecent() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(GLOBAL_SEARCH_RECENT_KEY);
  } catch {
    /* ignore */
  }
}

function loadRecent(): RecentEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(GLOBAL_SEARCH_RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is RecentEntry =>
        Boolean(x) &&
        typeof x === "object" &&
        typeof (x as RecentEntry).href === "string" &&
        typeof (x as RecentEntry).primary === "string",
    );
  } catch {
    return [];
  }
}

function saveRecent(entries: RecentEntry[]) {
  try {
    window.localStorage.setItem(GLOBAL_SEARCH_RECENT_KEY, JSON.stringify(entries.slice(0, RECENT_MAX)));
  } catch {
    /* ignore */
  }
}

function pushRecent(entry: Omit<RecentEntry, "at">) {
  const prev = loadRecent();
  const next = [{ ...entry, at: new Date().toISOString() }, ...prev.filter((e) => e.href !== entry.href)];
  saveRecent(next);
}

export default function GlobalHeaderSearch({ variant = "shell" }: Props) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const isPanel = variant === "panel";

  useEffect(() => {
    setRecent(loadRecent());
    return () => {
      abortRef.current?.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  // Press "/" to focus inline search when not typing in an input or inside a modal dialog.
  useEffect(() => {
    if (isPanel) return;
    function handler(e: KeyboardEvent) {
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = e.target as HTMLElement | null;
        if (el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable)) return;
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        e.preventDefault();
        inputRef.current?.focus();
      }
    }
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isPanel]);

  const runSearch = useCallback(async (q: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setSearchError(null);
    try {
      const params = new URLSearchParams({ q, limit: "8", scope: "all" });
      const data = await apiFetchJson<Partial<SearchResults>>(`/api/search?${params.toString()}`, {
        signal: controller.signal,
        redirectOnUnauthorized: false,
      });
      if (seq !== seqRef.current) return;
      const safe: SearchResults = {
        candidates: Array.isArray(data.candidates) ? data.candidates : [],
        jobs: Array.isArray(data.jobs) ? data.jobs : [],
        applications: Array.isArray(data.applications) ? data.applications : [],
        clients: Array.isArray(data.clients) ? data.clients : [],
      };
      setResults(safe);
      setActiveIndex(-1);
      setOpen(true);
    } catch (err: unknown) {
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setResults(null);
      setSearchError(err instanceof Error ? err.message : "Search failed.");
      setOpen(true);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = value.trim();
    if (q.length < 2) {
      abortRef.current?.abort();
      seqRef.current += 1;
      setResults(null);
      setSearchError(null);
      setLoading(false);
      setActiveIndex(-1);
      return;
    }
    setResults(null);
    setSearchError(null);
    debounceRef.current = setTimeout(() => {
      void runSearch(q);
    }, 280);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [value, runSearch]);

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleSelect = useCallback(() => {
    setOpen(false);
    setValue("");
    setActiveIndex(-1);
    setRecent(loadRecent());
  }, []);

  const flatOptions = useMemo<FlatOption[]>(() => {
    if (value.trim().length < 2) {
      return recent.map((r) => ({
        key: `r-${r.href}-${r.at}`,
        href: r.href,
        recent: { kind: r.kind, href: r.href, primary: r.primary, secondary: r.secondary },
      }));
    }
    if (!results) return [];
    const list: FlatOption[] = [];
    for (const c of results.candidates) {
      const href = c.latest_application_id != null ? `/candidates/${c.id}?application=${c.latest_application_id}` : `/candidates/${c.id}`;
      list.push({
        key: `c-${c.id}`,
        href,
        recent: { kind: "candidate", href, primary: c.full_name, secondary: [c.email, c.location].filter(Boolean).join(" · ") },
      });
    }
    for (const j of results.jobs) {
      const href = `/jobs/${j.id}`;
      list.push({
        key: `j-${j.id}`,
        href,
        recent: { kind: "job", href, primary: j.title, secondary: [j.company, j.location].filter(Boolean).join(" · ") },
      });
    }
    for (const cl of results.clients) {
      const href = `/clients/${cl.id}`;
      list.push({
        key: `cl-${cl.id}`,
        href,
        recent: { kind: "client", href, primary: cl.name, secondary: cl.website || "Client" },
      });
    }
    for (const a of results.applications) {
      const href = `/candidates/${a.candidate_id}?application=${a.id}`;
      list.push({
        key: `a-${a.id}`,
        href,
        recent: { kind: "application", href, primary: a.candidate_name, secondary: `${a.job_title} · ${a.stage}` },
      });
    }
    return list;
  }, [value, recent, results]);

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (activeIndex >= 0 && flatOptions[activeIndex]) {
        const chosen = flatOptions[activeIndex];
        pushRecent(chosen.recent);
        router.push(chosen.href);
        handleSelect();
        return;
      }
      const q = value.trim();
      if (!q) return;
      router.push(`/candidates?q=${encodeURIComponent(q)}`);
      setOpen(false);
    },
    [activeIndex, flatOptions, router, value, handleSelect],
  );

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
    } else if (e.key === "ArrowDown" && flatOptions.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev + 1) % flatOptions.length);
    } else if (e.key === "ArrowUp" && flatOptions.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev <= 0 ? flatOptions.length - 1 : prev - 1));
    }
  };

  const totalResults = results
    ? results.candidates.length + results.jobs.length + results.applications.length + results.clients.length
    : 0;

  const showRecentPanel = open && value.trim().length < 2 && recent.length > 0;
  const showSearchPanel = open && value.trim().length >= 2;
  const showDropdown = open && (showRecentPanel || showSearchPanel);

  let optionCursor = 0;

  return (
    <div ref={containerRef} className={isPanel ? "relative w-full" : "relative hidden min-w-0 max-w-lg flex-1 sm:block"}>
      <form onSubmit={handleSubmit} role="search">
        <div className="relative flex items-center">
          <Search
            className={["pointer-events-none absolute left-3 h-4 w-4", isPanel ? "text-slate-400" : "text-white/70"].join(" ")}
            aria-hidden
          />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={handleInputKeyDown}
            onFocus={() => {
              const r = loadRecent();
              setRecent(r);
              if (value.trim().length >= 2 || r.length > 0) setOpen(true);
            }}
            placeholder="Search candidates, jobs, clients…  /"
            className={[
              "w-full min-w-0 rounded-lg border px-3 py-2 pl-9 pr-9 text-sm outline-none transition focus:ring-2",
              isPanel
                ? "border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] text-[var(--ats-text)] placeholder:text-[var(--ats-text-soft)] focus:border-[var(--ats-primary)] focus:ring-[var(--ats-focus)]"
                : "border-white/30 bg-white/15 text-white placeholder:text-white/70 focus:border-white/50 focus:ring-white/30",
            ].join(" ")}
            aria-label="Global search"
            aria-expanded={showDropdown}
            aria-controls="global-search-results"
            aria-autocomplete="list"
          />
          {loading ? (
            <Loader2 className={["absolute right-3 h-4 w-4 animate-spin", isPanel ? "text-slate-400" : "text-white/70"].join(" ")} aria-hidden />
          ) : value ? (
            <button
              type="button"
              onClick={() => {
                setValue("");
                setResults(null);
                setSearchError(null);
                setOpen(false);
              }}
              className={[
                "absolute right-3 rounded p-0.5 transition",
                isPanel ? "text-[var(--ats-text-muted)] hover:bg-[var(--ats-bg-panel)]" : "text-white/70 hover:text-white",
              ].join(" ")}
              aria-label="Clear search"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          ) : null}
        </div>
      </form>

      {showDropdown ? (
        <div
          id="global-search-results"
          role="listbox"
          aria-label="Search suggestions"
          className="absolute left-0 right-0 top-full z-50 mt-1.5 max-h-[70vh] overflow-y-auto rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-elevated)] shadow-xl"
        >
          {showRecentPanel ? (
            <div className="border-b border-[var(--ats-border-subtle)]">
              <div className="flex items-center gap-2 px-4 py-2 text-[10px] font-bold uppercase tracking-wider text-[var(--ats-text-soft)]">
                <Clock className="h-3.5 w-3.5" aria-hidden />
                Recent
              </div>
              {recent.map((r, idx) => (
                <button
                  key={`${r.href}-${r.at}`}
                  type="button"
                  role="option"
                  aria-selected={activeIndex === idx}
                  onClick={() => {
                    pushRecent({ kind: r.kind, href: r.href, primary: r.primary, secondary: r.secondary });
                    router.push(r.href);
                    handleSelect();
                  }}
                  className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition ${
                    activeIndex === idx ? "bg-[var(--ats-selection)]" : "hover:bg-[var(--ats-bg-panel)]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-[var(--ats-text)]">{r.primary}</div>
                    {r.secondary ? <div className="truncate text-xs text-[var(--ats-text-muted)]">{r.secondary}</div> : null}
                  </div>
                </button>
              ))}
              <div className="px-4 py-2 text-[10px] text-[var(--ats-text-soft)]">Type 2+ characters to search</div>
            </div>
          ) : null}

          {showSearchPanel && searchError ? (
            <div role="alert" className="flex items-center justify-between gap-2 px-4 py-4 text-sm text-[var(--ats-danger)]">
              <span>{searchError}</span>
              <button
                type="button"
                onClick={() => void runSearch(value.trim())}
                className="shrink-0 font-semibold underline hover:no-underline"
              >
                Retry
              </button>
            </div>
          ) : null}

          {showSearchPanel && loading && !results && !searchError ? (
            <div className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-[var(--ats-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Searching…
            </div>
          ) : null}

          {showSearchPanel && results && !searchError ? (
            totalResults === 0 ? (
              <div className="px-4 py-6 text-center text-sm text-[var(--ats-text-muted)]">
                No results for &ldquo;{value.trim()}&rdquo;
              </div>
            ) : (
              <>
                {results.candidates.length > 0 ? (
                  <ResultSection title="Candidates" icon={<User className="h-3.5 w-3.5" aria-hidden />}>
                    {results.candidates.map((c) => {
                      const idx = optionCursor++;
                      const candHref =
                        c.latest_application_id != null
                          ? `/candidates/${c.id}?application=${c.latest_application_id}`
                          : `/candidates/${c.id}`;
                      return (
                        <ResultItem
                          key={`c-${c.id}`}
                          href={candHref}
                          selected={activeIndex === idx}
                          onNavigate={() => {
                            pushRecent({
                              kind: "candidate",
                              href: candHref,
                              primary: c.full_name,
                              secondary: [c.email, c.location].filter(Boolean).join(" · "),
                            });
                            handleSelect();
                          }}
                          primary={c.full_name}
                          secondary={[c.email, c.location].filter(Boolean).join(" · ")}
                          badge={c.status}
                          badgeColor={c.status === "Placed" ? "teal" : c.status === "Active" ? "emerald" : "slate"}
                        />
                      );
                    })}
                  </ResultSection>
                ) : null}

                {results.jobs.length > 0 ? (
                  <ResultSection title="Jobs" icon={<Briefcase className="h-3.5 w-3.5" aria-hidden />}>
                    {results.jobs.map((j) => {
                      const idx = optionCursor++;
                      return (
                        <ResultItem
                          key={`j-${j.id}`}
                          href={`/jobs/${j.id}`}
                          selected={activeIndex === idx}
                          onNavigate={() => {
                            pushRecent({
                              kind: "job",
                              href: `/jobs/${j.id}`,
                              primary: j.title,
                              secondary: [j.company, j.location].filter(Boolean).join(" · "),
                            });
                            handleSelect();
                          }}
                          primary={j.title}
                          secondary={[j.company, j.location].filter(Boolean).join(" · ")}
                          badge={j.status || "Open"}
                          badgeColor={
                            (j.status || "").toLowerCase().includes("open")
                              ? "emerald"
                              : (j.status || "").toLowerCase().includes("closed")
                                ? "slate"
                                : "amber"
                          }
                        />
                      );
                    })}
                  </ResultSection>
                ) : null}

                {results.clients.length > 0 ? (
                  <ResultSection title="Clients" icon={<Building2 className="h-3.5 w-3.5" aria-hidden />}>
                    {results.clients.map((cl) => {
                      const idx = optionCursor++;
                      return (
                        <ResultItem
                          key={`cl-${cl.id}`}
                          href={`/clients/${cl.id}`}
                          selected={activeIndex === idx}
                          onNavigate={() => {
                            pushRecent({ kind: "client", href: `/clients/${cl.id}`, primary: cl.name, secondary: cl.website || "Client" });
                            handleSelect();
                          }}
                          primary={cl.name}
                          secondary={cl.website || "Client record"}
                        />
                      );
                    })}
                  </ResultSection>
                ) : null}

                {results.applications.length > 0 ? (
                  <ResultSection title="Applications" icon={<FileText className="h-3.5 w-3.5" aria-hidden />}>
                    {results.applications.map((a) => {
                      const idx = optionCursor++;
                      const appHref = `/candidates/${a.candidate_id}?application=${a.id}`;
                      return (
                        <ResultItem
                          key={`a-${a.id}`}
                          href={appHref}
                          selected={activeIndex === idx}
                          onNavigate={() => {
                            pushRecent({
                              kind: "application",
                              href: appHref,
                              primary: a.candidate_name,
                              secondary: `${a.job_title} · ${a.stage}`,
                            });
                            handleSelect();
                          }}
                          primary={a.candidate_name}
                          secondary={`${a.job_title} · ${a.stage}`}
                          badge={a.stage}
                          badgeColor={
                            a.stage === "Selected"
                              ? "emerald"
                              : a.stage === "Rejected"
                                ? "red"
                                : a.stage === "Interview"
                                  ? "amber"
                                  : "teal"
                          }
                        />
                      );
                    })}
                  </ResultSection>
                ) : null}

                <div className="border-t border-[var(--ats-border-subtle)] px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      const q = value.trim();
                      router.push(`/candidates?q=${encodeURIComponent(q)}`);
                      handleSelect();
                    }}
                    className="text-xs font-semibold text-[var(--ats-primary)] hover:underline"
                  >
                    View all in candidates →
                  </button>
                </div>
              </>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ResultSection({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="border-b border-[var(--ats-border-subtle)] last:border-0">
      <div className="flex items-center gap-2 px-4 py-2 text-[10px] font-bold uppercase tracking-wider text-[var(--ats-text-soft)]">
        {icon}
        {title}
      </div>
      {children}
    </div>
  );
}

function ResultItem({
  href,
  onNavigate,
  primary,
  secondary,
  badge,
  badgeColor,
  selected,
}: {
  href: string;
  onNavigate: () => void;
  primary: string;
  secondary: string;
  badge?: string;
  badgeColor?: string;
  selected?: boolean;
}) {
  const colors: Record<string, string> = {
    emerald: "bg-emerald-50 text-emerald-700",
    amber: "bg-amber-50 text-amber-700",
    red: "bg-red-50 text-red-700",
    teal: "bg-[var(--ats-selection)] text-[var(--ats-primary)]",
    slate: "bg-slate-100 text-slate-600",
  };

  return (
    <Link
      href={href}
      role="option"
      aria-selected={Boolean(selected)}
      onClick={() => onNavigate()}
      className={`flex items-center gap-3 px-4 py-2.5 transition ${
        selected ? "bg-[var(--ats-selection)]" : "hover:bg-[var(--ats-bg-panel)]"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-[var(--ats-text)]">{primary}</div>
        {secondary ? <div className="truncate text-xs text-[var(--ats-text-muted)]">{secondary}</div> : null}
      </div>
      {badge ? (
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${colors[badgeColor ?? "slate"] ?? colors.slate}`}>
          {badge}
        </span>
      ) : null}
    </Link>
  );
}
