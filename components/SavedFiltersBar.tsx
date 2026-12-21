"use client";

import React, { useState } from "react";
import useSWR from "swr";
import { Bookmark, Plus, Trash2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

type SavedView = {
  id: number;
  page: string;
  name: string;
  filters: Record<string, string>;
};

export default function SavedFiltersBar({
  page,
  currentFilters,
  onApply,
}: {
  page: "candidates" | "jobs" | "pipeline";
  currentFilters: Record<string, string>;
  onApply: (filters: Record<string, string>) => void;
}) {
  const { data, mutate } = useSWR<{ views: SavedView[] }>(
    `/api/user/saved-views?page=${encodeURIComponent(page)}`,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [showInput, setShowInput] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const views = data?.views || [];

  async function savePreset(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    setErr(null);
    try {
      await apiFetchJson("/api/user/saved-views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ page, name: trimmed, filters: currentFilters }),
      });
      setName("");
      setShowInput(false);
      await mutate();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not save view.");
    } finally {
      setSaving(false);
    }
  }

  async function removePreset(id: number) {
    try {
      await apiFetchJson(`/api/user/saved-views?id=${encodeURIComponent(String(id))}`, {
        method: "DELETE",
      });
      await mutate();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not delete view.");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800/40">
      <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
        <Bookmark className="h-3.5 w-3.5 text-indigo-500" />
        Saved views
      </span>
      {views.map((view) => (
        <span
          key={view.id}
          className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-700 shadow-2xs dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200"
        >
          <button
            type="button"
            onClick={() => onApply(view.filters || {})}
            className="font-medium hover:text-indigo-700 dark:hover:text-indigo-400"
          >
            {view.name}
          </button>
          <button
            type="button"
            aria-label={`Remove saved view ${view.name}`}
            onClick={() => void removePreset(view.id)}
            className="text-slate-400 hover:text-rose-600"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </span>
      ))}
      {showInput ? (
        <form onSubmit={savePreset} className="inline-flex items-center gap-1.5">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="View name…"
            className="h-7 w-36 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-600 dark:bg-slate-900"
          />
          <button type="submit" disabled={saving} className={UI.primaryButton + " h-7 px-2.5 py-0 text-xs"}>
            {saving ? "…" : "Save"}
          </button>
          <button
            type="button"
            onClick={() => setShowInput(false)}
            className="text-slate-500 hover:text-slate-800"
          >
            Cancel
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setShowInput(true)}
          className="inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 px-2.5 py-1 font-medium text-slate-600 hover:border-indigo-400 hover:text-indigo-700 dark:border-slate-600 dark:text-slate-300"
        >
          <Plus className="h-3 w-3" /> Save current
        </button>
      )}
      {err ? <span className="text-rose-600">{err}</span> : null}
    </div>
  );
}
