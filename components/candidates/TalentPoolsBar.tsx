"use client";

import React, { useState } from "react";
import useSWR from "swr";
import { FolderPlus, Layers, Trash2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

type PoolRow = { id: number; name: string; member_count: number; member_ids: number[] };

export default function TalentPoolsBar({
  selectedCandidateIds,
  activePoolId,
  onSelectPool,
  onToast,
}: {
  selectedCandidateIds: number[];
  activePoolId: number | null;
  onSelectPool: (poolId: number | null, memberIds: number[] | null) => void;
  onToast: (message: string, variant?: "success" | "error") => void;
}) {
  const { data, mutate } = useSWR<{ pools: PoolRow[] }>("/api/talent-pools", dashboardFetcher, {
    revalidateOnFocus: false,
  });
  const [creating, setCreating] = useState(false);
  const [poolName, setPoolName] = useState("");

  const pools = data?.pools || [];

  async function createPool(e: React.FormEvent) {
    e.preventDefault();
    if (!poolName.trim()) return;
    try {
      await apiFetchJson("/api/talent-pools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "create", name: poolName.trim() }),
      });
      setPoolName("");
      setCreating(false);
      await mutate();
      onToast("Talent pool created.", "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not create pool.", "error");
    }
  }

  async function addSelectedToPool(poolId: number) {
    if (!selectedCandidateIds.length) return;
    try {
      await apiFetchJson("/api/talent-pools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "add_members", pool_id: poolId, candidate_ids: selectedCandidateIds }),
      });
      await mutate();
      onToast(`Added ${selectedCandidateIds.length} candidate(s) to pool.`, "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not add candidates to pool.", "error");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900">
      <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
        <Layers className="h-3.5 w-3.5 text-indigo-500" />
        Talent pools
      </span>
      <button
        type="button"
        onClick={() => onSelectPool(null, null)}
        className={[
          "rounded-full px-2.5 py-1 font-medium",
          activePoolId === null ? "bg-indigo-600 text-white" : "border border-slate-200 text-slate-600 hover:bg-slate-50",
        ].join(" ")}
      >
        All
      </button>
      {pools.map((pool) => {
        const active = activePoolId === pool.id;
        return (
          <span key={pool.id} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">
            <button
              type="button"
              onClick={() => onSelectPool(active ? null : pool.id, active ? null : (pool.member_ids || []).map(Number))}
              className={active ? "font-semibold text-indigo-700" : "font-medium text-slate-700 hover:text-indigo-700"}
            >
              {pool.name} ({pool.member_count})
            </button>
            {selectedCandidateIds.length > 0 ? (
              <button
                type="button"
                title={`Add ${selectedCandidateIds.length} selected`}
                onClick={() => void addSelectedToPool(pool.id)}
                className="text-emerald-700 hover:underline font-semibold"
              >
                +Add
              </button>
            ) : null}
            <button
              type="button"
              aria-label={`Delete pool ${pool.name}`}
              onClick={async () => {
                await apiFetchJson(`/api/talent-pools?id=${pool.id}`, { method: "DELETE" });
                if (active) onSelectPool(null, null);
                await mutate();
              }}
              className="text-slate-400 hover:text-rose-600"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </span>
        );
      })}
      {creating ? (
        <form onSubmit={createPool} className="inline-flex items-center gap-1.5">
          <input
            value={poolName}
            onChange={(e) => setPoolName(e.target.value)}
            placeholder="Pool name…"
            className="h-7 w-36 rounded-lg border border-slate-300 px-2 text-xs"
          />
          <button type="submit" className={UI.primaryButton + " h-7 px-2.5 py-0 text-xs"}>Create</button>
          <button type="button" onClick={() => setCreating(false)} className="text-slate-500">Cancel</button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 px-2.5 py-1 font-medium text-slate-600 hover:border-indigo-400 hover:text-indigo-700"
        >
          <FolderPlus className="h-3 w-3" /> New pool
        </button>
      )}
    </div>
  );
}
