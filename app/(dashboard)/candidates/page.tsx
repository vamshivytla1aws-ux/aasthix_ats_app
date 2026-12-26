"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import useSWR from "swr";
import { Bookmark, ChevronDown, Download, FolderPlus, Layers, Plus, RefreshCw, Search, Trash2, Upload, X } from "lucide-react";
import { useListSearchParam } from "@/lib/useListSearchParam";
import CandidateForm from "@/components/CandidateForm";
import BulkCandidateIntake from "@/components/BulkCandidateIntake";
import CandidatesTable, { type CandidateRow } from "@/components/candidates/CandidatesTable";
import AddToJobModal from "@/components/candidates/AddToJobModal";
import CandidateCompareModal from "@/components/candidates/CandidateCompareModal";
import { apiFetchJson, ApiError } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { csvSafeCell } from "@/lib/security";
import AccessGate from "@/components/AccessGate";
import Toast from "@/components/Toast";
import ViewportPortal from "@/components/ui/ViewportPortal";

type JobOption = { id: number; title: string; company: string };
type SavedView = { id: number; page: string; name: string; filters: Record<string, string> };
type PoolRow = { id: number; name: string; member_count: number; member_ids: number[] };
type QuickPill = "all" | "Active" | "Placed" | "unapplied" | "no_resume" | "no_phone";
type CandidateSort = "recent" | "oldest" | "name" | "email" | "location" | "company";

const SORT_OPTIONS: Array<{ value: CandidateSort; label: string }> = [
  { value: "recent", label: "Most recent" },
  { value: "oldest", label: "Oldest first" },
  { value: "name", label: "Name A–Z" },
  { value: "email", label: "Email A–Z" },
  { value: "location", label: "Location A–Z" },
  { value: "company", label: "Company A–Z" },
];

function CandidatesPageInner() {
  const {
    data: candidates = [],
    error: swrError,
    isLoading,
    isValidating,
    mutate: mutateCandidates,
  } = useSWR<CandidateRow[]>("/api/candidates", dashboardFetcher);
  const { data: jobs = [] } = useSWR<JobOption[]>("/api/jobs", dashboardFetcher);
  const { data: meData, error: meError } = useSWR<{
    user?: { role?: string };
    permissions?: Record<string, boolean>;
  }>("/api/auth/me", dashboardFetcher, { refreshInterval: 120_000 });
  const { data: savedViewsData, mutate: mutateViews } = useSWR<{ views: SavedView[] }>(
    "/api/user/saved-views?page=candidates",
    dashboardFetcher,
    { revalidateOnFocus: false }
  );
  const { data: poolsData, mutate: mutatePools } = useSWR<{ pools: PoolRow[] }>(
    "/api/talent-pools",
    dashboardFetcher,
    { revalidateOnFocus: false }
  );

  const canManage = useMemo(() => {
    if (meError) return false;
    if (!meData) return true;
    const role = (meData.user?.role || "").toLowerCase();
    return role === "admin" || role === "workspace_owner" || meData.permissions?.["candidates.manage"] === true;
  }, [meData, meError]);

  const [q, setQ] = useListSearchParam<string>("q", "");
  const [location, setLocation] = useListSearchParam<string>("location", "");
  const [skills, setSkills] = useListSearchParam<string>("skills", "");
  const [sort, setSort] = useListSearchParam<CandidateSort>("sort", "recent", ["recent", "oldest", "name", "email", "location", "company"]);
  const [pill, setPill] = useListSearchParam<QuickPill>("filter", "all", ["all", "Active", "Placed", "unapplied", "no_resume", "no_phone"]);

  const [activePoolId, setActivePoolId] = useState<number | null>(null);
  const [activePoolMembers, setActivePoolMembers] = useState<number[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  const [viewsMenuOpen, setViewsMenuOpen] = useState(false);
  const [poolsMenuOpen, setPoolsMenuOpen] = useState(false);
  const [newViewName, setNewViewName] = useState("");
  const [newPoolName, setNewPoolName] = useState("");

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [editCandidate, setEditCandidate] = useState<CandidateRow | null>(null);
  const [addToJobTargets, setAddToJobTargets] = useState<{ ids: number[]; label: string } | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [bulkTagMode, setBulkTagMode] = useState(false);
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [bulkTagBusy, setBulkTagBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; variant: "success" | "partial" | "error" } | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const savedViews = savedViewsData?.views ?? [];
  const pools = poolsData?.pools ?? [];

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable)) return;
      e.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const locationOptions = useMemo(
    () =>
      Array.from(new Set(candidates.map((c) => (c.location || "").trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [candidates]
  );

  // Base search/location/skills/pool slice for accurate pill counts
  const baseCandidates = useMemo(() => {
    const queryTokens = q.trim().toLowerCase().split(/[\s,]+/g).filter(Boolean);
    const skillTokens = skills.trim().toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
    const poolSet = activePoolId !== null && activePoolMembers ? new Set(activePoolMembers) : null;

    return candidates.filter((c) => {
      if (poolSet && !poolSet.has(Number(c.id))) return false;
      if (location && (c.location || "") !== location) return false;
      if (skillTokens.length > 0) {
        const candSkills = (c.skills || "").toLowerCase().split(",").map((s) => s.trim());
        if (!skillTokens.every((t) => candSkills.some((sk) => sk.includes(t)))) return false;
      }
      if (queryTokens.length > 0) {
        const haystack = [
          c.full_name, c.email, c.phone, c.location, c.skills,
          c.applied_company_names, c.applied_job_titles, c.latest_job_title,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!queryTokens.every((tok) => haystack.includes(tok))) return false;
      }
      return true;
    });
  }, [candidates, q, location, skills, activePoolId, activePoolMembers]);

  const counts = useMemo(() => {
    let active = 0;
    let placed = 0;
    let unapplied = 0;
    let noResume = 0;
    let noPhone = 0;
    for (const c of baseCandidates) {
      if (c.status === "Placed") placed += 1;
      else active += 1;
      if (!c.latest_application_id) unapplied += 1;
      if (!String(c.resume_url || "").trim()) noResume += 1;
      if (!String(c.phone || "").trim()) noPhone += 1;
    }
    return { all: baseCandidates.length, active, placed, unapplied, noResume, noPhone };
  }, [baseCandidates]);

  const visibleRows = useMemo(() => {
    const filtered = baseCandidates.filter((c) => {
      if (pill === "Active") return c.status !== "Placed";
      if (pill === "Placed") return c.status === "Placed";
      if (pill === "unapplied") return !c.latest_application_id;
      if (pill === "no_resume") return !String(c.resume_url || "").trim();
      if (pill === "no_phone") return !String(c.phone || "").trim();
      return true;
    });
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (sort === "name") return (a.full_name || "").localeCompare(b.full_name || "") || a.id - b.id;
      if (sort === "email") return (a.email || "").localeCompare(b.email || "") || a.id - b.id;
      if (sort === "location") return (a.location || "").localeCompare(b.location || "") || a.id - b.id;
      if (sort === "company") return (a.applied_company_names || "").localeCompare(b.applied_company_names || "") || a.id - b.id;
      const ta = new Date(a.created_at || 0).getTime() || 0;
      const tb = new Date(b.created_at || 0).getTime() || 0;
      if (sort === "oldest") return ta - tb || a.id - b.id;
      return tb - ta || b.id - a.id;
    });
    return sorted;
  }, [baseCandidates, pill, sort]);

  const selectedList = useMemo(() => candidates.filter((c) => selectedIds.has(c.id)), [candidates, selectedIds]);

  const toggleOne = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const togglePage = useCallback((ids: number[], selectAll: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (selectAll) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  async function handleDelete(c: CandidateRow) {
    if (!(await appConfirm(`Delete candidate "${c.full_name || c.email}" and all linked applications?`))) return;
    try {
      await apiFetchJson("/api/candidates", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id }),
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(c.id);
        return next;
      });
      void mutateCandidates((prev) => (prev ? prev.filter((x) => x.id !== c.id) : prev), { revalidate: true });
      setToast({ message: "Candidate deleted.", variant: "success" });
    } catch (err) {
      const msg = err instanceof ApiError && err.status === 403 ? `${err.message} — candidates.manage required.` : (err as Error)?.message || "Delete failed";
      setToast({ message: msg, variant: "error" });
    }
  }

  async function handleExportCsv() {
    void apiFetchJson("/api/candidates/export-audit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: visibleRows.length, filters: { q, location, skills, pill, activePoolId } }),
    }).catch(() => {});

    const headers = ["Name", "Email", "Phone", "Location", "Skills", "Latest Job", "Stage", "Source", "Added", "Status"];
    const lines = [headers.join(",")];
    for (const c of visibleRows) {
      lines.push(
        [
          c.full_name || "", c.email || "", c.phone || "", c.location || "",
          c.skills || "", c.latest_job_title || "", c.latest_stage || "",
          c.source || "UI", c.created_at ? new Date(c.created_at).toISOString().slice(0, 10) : "", c.status || "Active",
        ]
          .map((v) => csvSafeCell(v))
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `candidates-export-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCopyEmails() {
    const emails = Array.from(new Set(selectedList.map((c) => c.email).filter(Boolean)));
    if (!emails.length) {
      setToast({ message: "No emails on selected candidates.", variant: "error" });
      return;
    }
    try {
      await navigator.clipboard.writeText(emails.join(", "));
      setToast({ message: `Copied ${emails.length} email(s) to clipboard.`, variant: "success" });
    } catch {
      setToast({ message: "Clipboard permission blocked.", variant: "error" });
    }
  }

  async function saveCurrentView(e: React.FormEvent) {
    e.preventDefault();
    const name = newViewName.trim();
    if (!name) return;
    try {
      await apiFetchJson("/api/user/saved-views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ page: "candidates", name, filters: { q, location, skills, filter: pill, sort } }),
      });
      setNewViewName("");
      await mutateViews();
      setToast({ message: `Saved view "${name}".`, variant: "success" });
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : "Could not save view.", variant: "error" });
    }
  }

  async function createPool(e: React.FormEvent) {
    e.preventDefault();
    const name = newPoolName.trim();
    if (!name) return;
    try {
      await apiFetchJson("/api/talent-pools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "create", name }),
      });
      setNewPoolName("");
      await mutatePools();
      setToast({ message: `Pool "${name}" created.`, variant: "success" });
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : "Could not create pool.", variant: "error" });
    }
  }

  async function addSelectedToPool(poolId: number) {
    if (!selectedIds.size) return;
    try {
      await apiFetchJson("/api/talent-pools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "add_members", pool_id: poolId, candidate_ids: Array.from(selectedIds) }),
      });
      await mutatePools();
      setPoolsMenuOpen(false);
      setToast({ message: `Added ${selectedIds.size} candidate(s) to pool.`, variant: "success" });
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : "Could not add to pool.", variant: "error" });
    }
  }

  async function runBulkTags() {
    const add_tags = bulkTagInput.split(",").map((t) => t.trim()).filter(Boolean);
    if (!add_tags.length) return;
    setBulkTagBusy(true);
    try {
      const res = await apiFetchJson<{ updated: number }>("/api/candidates/bulk-tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_ids: Array.from(selectedIds), add_tags }),
      });
      setBulkTagInput("");
      setBulkTagMode(false);
      void mutateCandidates();
      setToast({ message: `Updated tags on ${res.updated} candidate(s).`, variant: "success" });
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : "Tagging failed.", variant: "error" });
    } finally {
      setBulkTagBusy(false);
    }
  }

  const activePoolName = activePoolId != null ? pools.find((p) => p.id === activePoolId)?.name : null;
  const hasFilters = Boolean(q || location || skills || pill !== "all" || activePoolId !== null || sort !== "recent");

  return (
    <AccessGate permissionKey="candidates.view">
      {toast ? <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} autoHideMs={3500} /> : null}

      <div className="mx-auto w-full max-w-[1680px] space-y-4 px-4 py-5 sm:px-6">
        {/* Compact Header */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Candidates</h1>
            <p className="mt-0.5 text-sm text-slate-500">
              {swrError ? (
                <span className="text-rose-600">{(swrError as Error).message}</span>
              ) : isLoading ? (
                "Loading talent pool…"
              ) : (
                <>
                  {counts.all} in {activePoolName ? `"${activePoolName}"` : "pool"}
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManage ? (
              <>
                <button
                  type="button"
                  onClick={() => setAddModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#0d5f59]"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  Add candidate
                </button>
                <button
                  type="button"
                  onClick={() => setBulkModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden />
                  Bulk upload
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => void mutateCandidates()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isValidating ? "animate-spin" : ""}`} aria-hidden />
              Refresh
            </button>
          </div>
        </header>

        {/* Single sticky toolbar */}
        <div className="sticky top-[4.25rem] z-30 rounded-2xl border border-slate-200/90 bg-white/95 p-3 shadow-sm backdrop-blur">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[230px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                ref={searchRef}
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search name, email, phone, skills, job…"
                className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/20"
              />
            </div>

            <select
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              aria-label="Filter by location"
              className="max-w-[165px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0f766e]"
            >
              <option value="">All locations</option>
              {locationOptions.map((loc) => (
                <option key={loc} value={loc}>{loc}</option>
              ))}
            </select>

            <input
              value={skills}
              onChange={(e) => setSkills(e.target.value)}
              placeholder="Skills filter…"
              className="w-[150px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none placeholder:text-slate-400 focus:border-[#0f766e]"
            />

            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as CandidateSort)}
              aria-label="Sort candidates"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0f766e]"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>Sort: {opt.label}</option>
              ))}
            </select>

            {/* Saved views dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setViewsMenuOpen((v) => !v);
                  setPoolsMenuOpen(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <Bookmark className="h-3.5 w-3.5 text-slate-500" aria-hidden />
                Saved views
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden />
              </button>
              {viewsMenuOpen ? (
                <div className="absolute right-0 z-40 mt-2 w-64 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xl">
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Saved views</div>
                  {savedViews.length === 0 ? (
                    <div className="py-1.5 text-xs text-slate-500">No saved views yet.</div>
                  ) : (
                    <div className="max-h-40 space-y-1 overflow-y-auto">
                      {savedViews.map((v) => (
                        <div key={v.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-slate-50">
                          <button
                            type="button"
                            onClick={() => {
                              setQ(v.filters?.q || "");
                              setLocation(v.filters?.location || "");
                              setSkills(v.filters?.skills || "");
                              const f = v.filters?.filter;
                              if (f === "Active" || f === "Placed" || f === "unapplied" || f === "no_resume" || f === "no_phone") setPill(f);
                              else setPill("all");
                              setViewsMenuOpen(false);
                            }}
                            className="truncate text-xs font-medium text-slate-700 hover:text-[#0f766e]"
                          >
                            {v.name}
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${v.name}`}
                            onClick={async () => {
                              await apiFetchJson(`/api/user/saved-views?id=${v.id}`, { method: "DELETE" });
                              await mutateViews();
                            }}
                            className="text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <form onSubmit={saveCurrentView} className="mt-2 flex gap-1.5 border-t border-slate-100 pt-2">
                    <input
                      value={newViewName}
                      onChange={(e) => setNewViewName(e.target.value)}
                      placeholder="Save current as…"
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1 text-xs"
                    />
                    <button type="submit" className="rounded-lg bg-[#0f766e] px-2.5 py-1 text-xs font-semibold text-white">
                      Save
                    </button>
                  </form>
                </div>
              ) : null}
            </div>

            {/* Talent pools dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setPoolsMenuOpen((v) => !v);
                  setViewsMenuOpen(false);
                }}
                className={[
                  "inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium",
                  activePoolId != null
                    ? "border-[#0f766e] bg-teal-50 text-[#0f766e]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
                ].join(" ")}
              >
                <Layers className="h-3.5 w-3.5" aria-hidden />
                {activePoolName ? activePoolName : "Pools"}
                <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden />
              </button>
              {poolsMenuOpen ? (
                <div className="absolute right-0 z-40 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xl">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Talent pools</span>
                    {activePoolId != null ? (
                      <button
                        type="button"
                        onClick={() => {
                          setActivePoolId(null);
                          setActivePoolMembers(null);
                          setPoolsMenuOpen(false);
                        }}
                        className="text-[11px] font-semibold text-[#0f766e] hover:underline"
                      >
                        Show all
                      </button>
                    ) : null}
                  </div>
                  {pools.length === 0 ? (
                    <div className="py-1.5 text-xs text-slate-500">No pools yet.</div>
                  ) : (
                    <div className="max-h-44 space-y-1 overflow-y-auto">
                      {pools.map((pool) => (
                        <div key={pool.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-slate-50">
                          <button
                            type="button"
                            onClick={() => {
                              setActivePoolId(pool.id);
                              setActivePoolMembers((pool.member_ids || []).map(Number));
                              setPoolsMenuOpen(false);
                            }}
                            className="truncate text-xs font-medium text-slate-700 hover:text-[#0f766e]"
                          >
                            {pool.name} ({pool.member_count})
                          </button>
                          <div className="flex shrink-0 items-center gap-2">
                            {selectedIds.size > 0 ? (
                              <button
                                type="button"
                                onClick={() => void addSelectedToPool(pool.id)}
                                className="text-[11px] font-semibold text-[#0f766e] hover:underline"
                              >
                                +Add ({selectedIds.size})
                              </button>
                            ) : null}
                            <button
                              type="button"
                              aria-label={`Delete pool ${pool.name}`}
                              onClick={async () => {
                                await apiFetchJson(`/api/talent-pools?id=${pool.id}`, { method: "DELETE" });
                                if (activePoolId === pool.id) {
                                  setActivePoolId(null);
                                  setActivePoolMembers(null);
                                }
                                await mutatePools();
                              }}
                              className="text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <form onSubmit={createPool} className="mt-2 flex gap-1.5 border-t border-slate-100 pt-2">
                    <input
                      value={newPoolName}
                      onChange={(e) => setNewPoolName(e.target.value)}
                      placeholder="New pool name…"
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1 text-xs"
                    />
                    <button type="submit" className="inline-flex items-center gap-1 rounded-lg bg-[#0f766e] px-2.5 py-1 text-xs font-semibold text-white">
                      <FolderPlus className="h-3 w-3" /> Create
                    </button>
                  </form>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              Export
            </button>

            {hasFilters ? (
              <button
                type="button"
                onClick={() => {
                  setQ("");
                  setLocation("");
                  setSkills("");
                  setPill("all");
                  setSort("recent");
                  setActivePoolId(null);
                  setActivePoolMembers(null);
                }}
                className="rounded-xl px-2 py-2 text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                Reset
              </button>
            ) : null}
          </div>
        </div>

        {/* Quick filter pills */}
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ["all", "All", counts.all],
              ["Active", "Active", counts.active],
              ["Placed", "Placed", counts.placed],
              ["unapplied", "Unapplied", counts.unapplied],
              ["no_resume", "No resume", counts.noResume],
              ["no_phone", "Missing phone", counts.noPhone],
            ] as Array<[QuickPill, string, number]>
          ).map(([id, label, count]) => {
            const active = pill === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setPill(id)}
                className={[
                  "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                  active
                    ? "border-[#0f766e] bg-[#0f766e] text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
                ].join(" ")}
              >
                {label}
                <span
                  className={[
                    "rounded-full px-1.5 py-0.5 text-[10px] tabular-nums",
                    active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600",
                  ].join(" ")}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Table / States */}
        {swrError && candidates.length === 0 ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
            <div className="font-semibold text-rose-900">Unable to load candidates</div>
            <p className="mt-1 text-sm text-rose-700">{(swrError as Error).message}</p>
            <button type="button" onClick={() => void mutateCandidates()} className="mt-3 rounded-xl border border-rose-200 bg-white px-4 py-1.5 text-xs font-semibold text-rose-700">
              Retry
            </button>
          </div>
        ) : isLoading ? (
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-slate-100" />
            ))}
          </div>
        ) : (
          <CandidatesTable
            rows={visibleRows}
            selectedIds={selectedIds}
            canManage={canManage}
            onToggleOne={toggleOne}
            onTogglePage={togglePage}
            onEdit={(c) => setEditCandidate(c)}
            onDelete={(c) => void handleDelete(c)}
            onAddToJob={(c) =>
              setAddToJobTargets({ ids: [c.id], label: c.full_name || c.email })
            }
            sort={sort}
            onToggleAddedSort={() => setSort(sort === "recent" ? "oldest" : "recent")}
          />
        )}

        {/* Floating dark-teal bulk bar */}
        {selectedIds.size > 0 && canManage ? (
          <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-[#0d3b38] px-4 py-2.5 text-xs text-white shadow-2xl">
              <span className="border-r border-white/20 pr-3 font-semibold tabular-nums">
                {selectedIds.size} selected
              </span>
              {bulkTagMode ? (
                <div className="flex items-center gap-1.5">
                  <input
                    value={bulkTagInput}
                    onChange={(e) => setBulkTagInput(e.target.value)}
                    placeholder="tag1, tag2…"
                    className="w-40 rounded-lg border border-white/20 bg-white/10 px-2.5 py-1 text-xs text-white placeholder:text-white/50 outline-none"
                  />
                  <button
                    type="button"
                    disabled={bulkTagBusy || !bulkTagInput.trim()}
                    onClick={() => void runBulkTags()}
                    className="rounded-lg bg-[#0f766e] px-3 py-1 font-semibold hover:bg-[#149188] disabled:opacity-50"
                  >
                    {bulkTagBusy ? "…" : "Apply"}
                  </button>
                  <button type="button" onClick={() => setBulkTagMode(false)} className="px-1.5 text-white/75 hover:text-white">
                    Back
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setAddToJobTargets({
                        ids: Array.from(selectedIds),
                        label: `${selectedIds.size} selected candidate(s)`,
                      })
                    }
                    className="rounded-lg border border-white/20 bg-white/10 px-3 py-1 font-semibold hover:bg-white/20"
                  >
                    Add to job
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkTagMode(true)}
                    className="rounded-lg border border-white/20 bg-white/10 px-3 py-1 font-semibold hover:bg-white/20"
                  >
                    Add tags
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPoolsMenuOpen(true);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    className="rounded-lg border border-white/20 bg-white/10 px-3 py-1 font-semibold hover:bg-white/20"
                  >
                    Add to pool
                  </button>
                  <button
                    type="button"
                    disabled={selectedList.length < 2 || selectedList.length > 4}
                    onClick={() => setCompareOpen(true)}
                    className="rounded-lg border border-white/20 bg-white/10 px-3 py-1 font-semibold hover:bg-white/20 disabled:opacity-40"
                    title="Select 2 to 4 candidates to compare"
                  >
                    Compare ({selectedList.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyEmails()}
                    className="rounded-lg border border-white/20 bg-white/10 px-3 py-1 font-semibold hover:bg-white/20"
                  >
                    Copy emails
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelectedIds(new Set());
                  setBulkTagMode(false);
                }}
                className="pl-2 font-semibold text-white/80 hover:text-white"
              >
                Clear
              </button>
            </div>
          </div>
        ) : null}

        {/* + Add candidate modal */}
        {addModalOpen ? (
          <ViewportPortal onClose={() => setAddModalOpen(false)}>
            <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4">
              <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close" data-viewport-close />
              <div className="relative z-10 max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
                <div className="mb-4 flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Add candidate</h2>
                    <p className="text-xs text-slate-500">Drop a resume to auto-fill fields locally before saving.</p>
                  </div>
                  <button type="button" data-viewport-close className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50" aria-label="Close">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <CandidateForm
                  onCancel={() => setAddModalOpen(false)}
                  onCreated={() => {
                    void mutateCandidates();
                    setAddModalOpen(false);
                  }}
                />
              </div>
            </div>
          </ViewportPortal>
        ) : null}

        {/* Bulk upload modal */}
        {bulkModalOpen ? (
          <ViewportPortal onClose={() => setBulkModalOpen(false)}>
            <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4">
              <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close" data-viewport-close />
              <div className="relative z-10 max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
                <div className="mb-4 flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Bulk upload resumes</h2>
                    <p className="text-xs text-slate-500">Parse multiple PDF/DOC/DOCX resumes and review duplicates before importing.</p>
                  </div>
                  <button type="button" data-viewport-close className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50" aria-label="Close">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <BulkCandidateIntake onImported={() => void mutateCandidates()} />
              </div>
            </div>
          </ViewportPortal>
        ) : null}

        {/* Edit candidate modal */}
        {editCandidate ? (
          <ViewportPortal onClose={() => setEditCandidate(null)}>
            <div className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4">
              <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close" data-viewport-close />
              <div className="relative z-10 max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
                <div className="mb-4 flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Edit candidate</h2>
                    <p className="text-xs text-slate-500">{editCandidate.full_name}</p>
                  </div>
                  <button type="button" data-viewport-close className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50" aria-label="Close">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <CandidateForm
                  mode="edit"
                  initialCandidate={editCandidate}
                  onCancel={() => setEditCandidate(null)}
                  onCreated={() => {
                    void mutateCandidates();
                    setEditCandidate(null);
                  }}
                />
              </div>
            </div>
          </ViewportPortal>
        ) : null}

        {/* Add to job modal */}
        <AddToJobModal
          open={addToJobTargets !== null}
          candidateIds={addToJobTargets?.ids ?? []}
          candidateLabel={addToJobTargets?.label ?? ""}
          jobs={jobs}
          onClose={() => setAddToJobTargets(null)}
          onDone={({ created, skipped, jobTitle }) => {
            setSelectedIds(new Set());
            void mutateCandidates();
            setToast({
              message:
                skipped > 0
                  ? `Added ${created} to ${jobTitle} (${skipped} already applied).`
                  : `Added ${created} to ${jobTitle}.`,
              variant: created > 0 ? "success" : "partial",
            });
          }}
        />

        <CandidateCompareModal open={compareOpen} candidates={selectedList} onClose={() => setCompareOpen(false)} />
      </div>
    </AccessGate>
  );
}

export default function CandidatesPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-2xl border border-slate-200 bg-white p-8">
          <div className="h-6 w-48 animate-pulse rounded bg-slate-200" />
        </div>
      }
    >
      <CandidatesPageInner />
    </Suspense>
  );
}
