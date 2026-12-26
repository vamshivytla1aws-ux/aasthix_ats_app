"use client";

import Link from "next/link";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import { useCallback, useEffect, useState } from "react";
import { BrainCircuit, Plus, RefreshCw, Search, Trash2 } from "lucide-react";

type Row = {
  id: number;
  title: string;
  status: string;
  candidate_name: string;
  candidate_email: string;
  job_title: string;
  difficulty: string;
  question_count: number;
  duration_minutes: number;
  overall_score: number | null;
  integrity_risk: string | null;
  evaluation_status: string;
  created_at: string;
};

function badge(status: string) {
  if (status === "COMPLETED")
    return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  if (status === "IN_PROGRESS" || status === "PROCESSING")
    return "bg-teal-50 text-teal-700 ring-teal-200";
  if (status === "FAILED" || status === "CANCELLED")
    return "bg-rose-50 text-rose-700 ring-rose-200";
  return "bg-amber-50 text-amber-800 ring-amber-200";
}

async function parseJsonSafe(response: Response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { error: `Unexpected server response (${response.status})` };
  }
}

export default function AiInterviewList() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [canCreate, setCanCreate] = useState(false);
  const [canReview, setCanReview] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  const load = useCallback(async (opts?: { search?: string; status?: string }) => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams();
      const s = (opts?.search ?? search).trim();
      const st = opts?.status ?? statusFilter;
      if (s) qs.set("search", s);
      if (st) qs.set("status", st);
      const url = `/api/ai-interviews${qs.toString() ? `?${qs.toString()}` : ""}`;
      const r = await fetch(url, { cache: "no-store" });
      const d = await parseJsonSafe(r);
      if (!r.ok) throw new Error(d.error || "Failed to load");
      setRows(d.interviews || []);
      setCanCreate(d.configuration?.can_create === true);
      setCanReview(d.configuration?.can_review === true);
      setCanDelete(d.configuration?.can_delete === true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter]);

  async function remove(row: Row) {
    if (
      !(await appConfirm(
        `Permanently delete the AI interview for ${row.candidate_name}? This also deletes its report and stored media.`,
      ))
    )
      return;
    setDeletingId(row.id);
    setError("");
    try {
      const r = await fetch(`/api/ai-interviews/${row.id}/delete`, {
        method: "DELETE",
      });
      const d = await parseJsonSafe(r);
      if (!r.ok) {
        setError(d.error || "Interview could not be deleted");
        return;
      }
      setRows((current) => current.filter((item) => item.id !== row.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Interview could not be deleted");
    } finally {
      setDeletingId(null);
    }
  }

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <BrainCircuit className="h-7 w-7 text-[#0f766e]" />
            <h1 className="text-2xl font-bold text-[var(--ats-text)]">AI Interviews</h1>
          </div>
          <p className="mt-1 text-sm text-[var(--ats-text-muted)]">
            Create secure browser interviews and review performance separately
            from integrity signals.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-4 py-2 text-sm font-semibold text-[var(--ats-text)] hover:bg-slate-500/10"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
          {canCreate && (
            <Link
              href="/ai-interviews/create"
              className="inline-flex items-center gap-2 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#0d5f59]"
            >
              <Plus className="h-4 w-4" />
              Create AI interview
            </Link>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ats-text-muted)]" />
          <input
            type="search"
            aria-label="Search AI interviews by candidate, job, or title"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search candidate, job, or interview title…"
            className="w-full rounded-xl border border-[var(--ats-border)] bg-transparent py-2 pl-9 pr-3 text-sm text-[var(--ats-text)] outline-none focus:border-[#0f766e]"
          />
        </div>
        <select
          aria-label="Filter AI interviews by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-3 py-2 text-sm text-[var(--ats-text)] outline-none focus:border-[#0f766e]"
        >
          <option value="">All statuses</option>
          <option value="DRAFT">Draft</option>
          <option value="READY">Ready</option>
          <option value="IN_PROGRESS">In progress</option>
          <option value="PROCESSING">Processing</option>
          <option value="COMPLETED">Completed</option>
          <option value="FAILED">Failed</option>
          <option value="CANCELLED">Cancelled</option>
          <option value="EXPIRED">Expired</option>
        </select>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          {error}
        </div>
      )}
      <div className="overflow-x-auto rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] shadow-sm">
        <table className="min-w-full text-left text-sm" aria-label="AI interviews list">
          <thead className="bg-[var(--ats-bg-subtle,rgba(15,118,110,0.04))] text-xs uppercase tracking-wide text-[var(--ats-text-muted)]">
            <tr>
              <th className="px-4 py-3">Candidate</th>
              <th className="px-4 py-3">Job</th>
              <th className="px-4 py-3">Interview</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Score</th>
              <th className="px-4 py-3">Integrity</th>
              <th className="px-4 py-3">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--ats-border)]">
            {loading ? (
              <tr>
                <td
                  colSpan={7}
                  className="px-4 py-12 text-center text-[var(--ats-text-muted)]"
                >
                  Loading AI interviews...
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-8">
                  <div className="mx-auto flex max-w-sm flex-col items-center justify-center text-center rounded-2xl border border-dashed border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-8">
                    <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-teal-50 text-[#0f766e] mb-4 dark:bg-teal-900/30">
                      <BrainCircuit className="h-6 w-6" />
                    </div>
                    <h3 className="font-display font-semibold text-[var(--ats-text)] text-lg">
                      No AI interviews found
                    </h3>
                    <p className="mt-2 text-sm text-[var(--ats-text-muted)]">
                      {search || statusFilter
                        ? "Try clearing your search or status filter."
                        : "Create an AI interview to autonomously screen and evaluate your candidates."}
                    </p>
                  </div>
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  className="hover:bg-teal-50/40 dark:hover:bg-slate-800/50"
                >
                  <td className="px-4 py-3">
                    <div className="font-semibold text-[var(--ats-text)]">
                      {row.candidate_name}
                    </div>
                    <div className="text-xs text-[var(--ats-text-muted)]">
                      {row.candidate_email}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-[var(--ats-text)]">{row.job_title}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-[var(--ats-text)]">
                      {row.title}
                    </div>
                    <div className="text-xs text-[var(--ats-text-muted)]">
                      {row.question_count} questions · {row.duration_minutes}{" "}
                      min
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${badge(row.status)}`}
                    >
                      {row.status.replaceAll("_", " ")}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-semibold text-[var(--ats-text)]">
                    {row.overall_score == null
                      ? "—"
                      : `${Math.round(Number(row.overall_score))}%`}
                  </td>
                  <td className="px-4 py-3 text-xs font-semibold text-[var(--ats-text-muted)]">
                    {row.integrity_risk ? row.integrity_risk.replaceAll("_", " ") : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Link
                        href={`/ai-interviews/${row.id}`}
                        aria-label={`Open interview for ${row.candidate_name}`}
                        className="font-semibold text-[#0f766e] hover:text-[#0d5f59]"
                      >
                        Open
                      </Link>
                      {canReview && row.status === "COMPLETED" && (
                        <Link
                          href={`/ai-interviews/${row.id}/report`}
                          aria-label={`Open report for ${row.candidate_name}`}
                          className="font-semibold text-emerald-700 hover:text-emerald-900"
                        >
                          Report
                        </Link>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          disabled={deletingId === row.id}
                          onClick={() => void remove(row)}
                          aria-label={`Delete interview for ${row.candidate_name}`}
                          className="text-rose-600 hover:text-rose-800 disabled:opacity-40"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
