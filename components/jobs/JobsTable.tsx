"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Lock,
  Mail,
  MoreVertical,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  formatIstDateTimeTooltip,
  formatShortDate,
  initialsFromName,
  jobDaysOpen,
  jobStatusOptionsForSelect,
  jobStatusPillClass,
  type JobRiskRow,
  type JobRow,
} from "@/components/jobs/jobTypes";

export default function JobsTable({
  jobs,
  totalCount,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  currentUserId,
  canManage,
  riskByJobId,
  selectedIds,
  onToggleSelect,
  onToggleSelectAllVisible,
  onInlineStatusChange,
  onPreviewJd,
  onMatch,
  onEdit,
  onClone,
  onSendJd,
  onCopyCareersLink,
  onArchiveClose,
  onDelete,
  returnToQs,
  sort = "recent",
  onToggleAgeSort,
}: {
  jobs: JobRow[];
  totalCount: number;
  page: number;
  pageSize: number;
  onPageChange: (next: number) => void;
  onPageSizeChange: (next: number) => void;
  currentUserId: number | null;
  canManage: boolean;
  riskByJobId: Map<number, JobRiskRow>;
  selectedIds: Set<number>;
  onToggleSelect: (id: number) => void;
  onToggleSelectAllVisible: (editableIds: number[]) => void;
  onInlineStatusChange: (job: JobRow, nextStatus: string) => void;
  onPreviewJd: (job: JobRow) => void;
  onMatch: (job: JobRow) => void;
  onEdit: (job: JobRow) => void;
  onClone: (job: JobRow) => void;
  onSendJd: (job: JobRow) => void;
  onCopyCareersLink: (job: JobRow) => void;
  onArchiveClose: (job: JobRow) => void;
  onDelete: (job: JobRow) => void;
  returnToQs: string;
  sort?: string;
  onToggleAgeSort?: () => void;
}) {
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openMenuId === null) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpenMenuId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenuId(null);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenuId]);

  const editableIds = jobs.filter((j) => canManage && j.can_edit !== false).map((j) => j.id);
  const allEditableSelected =
    editableIds.length > 0 && editableIds.every((id) => selectedIds.has(id));
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const startRow = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const endRow = Math.min(totalCount, page * pageSize);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
              <th className="w-10 px-4 py-3">
                <input
                  type="checkbox"
                  checked={allEditableSelected}
                  disabled={editableIds.length === 0}
                  onChange={() => onToggleSelectAllVisible(editableIds)}
                  aria-label="Select all editable jobs on this page"
                  className="h-4 w-4 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]"
                />
              </th>
              <th className="px-3 py-3">Role &amp; Client</th>
              <th className="px-3 py-3">Owner</th>
              <th className="px-3 py-3">Pipeline</th>
              <th className="w-20 px-3 py-3 text-center">Openings</th>
              <th className="w-40 px-3 py-3">Status</th>
              <th className="w-36 px-3 py-3">
                {onToggleAgeSort ? (
                  <button
                    type="button"
                    onClick={onToggleAgeSort}
                    className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-[#0f766e]"
                    title="Sort by date added (latest / oldest)"
                  >
                    Risk / Age
                    {sort === "recent" ? (
                      <ArrowDown className="h-3 w-3 text-[#0f766e]" aria-hidden />
                    ) : sort === "oldest" ? (
                      <ArrowUp className="h-3 w-3 text-[#0f766e]" aria-hidden />
                    ) : (
                      <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden />
                    )}
                  </button>
                ) : (
                  "Risk / Age"
                )}
              </th>
              <th className="w-56 px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {jobs.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                  No jobs match your current filters.
                </td>
              </tr>
            ) : (
              jobs.map((job) => {
                const isEditable = canManage && job.can_edit !== false;
                const isSelected = selectedIds.has(job.id);
                const risk = riskByJobId.get(job.id);
                const isHighRisk = Boolean(risk && Number(risk.risk_score) >= 75);
                const ageDays = jobDaysOpen(job.created_at);
                const sc = job.stage_counts;
                const appTotal = job.application_count ?? 0;
                const isMine = currentUserId != null && job.created_by_user_id === currentUserId;
                const detailHref = returnToQs ? `/jobs/${job.id}?returnTo=${encodeURIComponent(returnToQs)}` : `/jobs/${job.id}`;

                return (
                  <tr
                    key={job.id}
                    className={[
                      "transition",
                      isSelected
                        ? "bg-teal-50/70 dark:bg-teal-950/25"
                        : "hover:bg-slate-50/80 dark:hover:bg-slate-800/40",
                    ].join(" ")}
                  >
                    <td className="px-4 py-3 align-middle">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={!isEditable}
                        onChange={() => onToggleSelect(job.id)}
                        aria-label={`Select ${job.title}`}
                        title={isEditable ? "Select job" : "Read-only (outside your edit scope)"}
                        className="h-4 w-4 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e] disabled:opacity-35"
                      />
                    </td>

                    <td className="px-3 py-3 align-middle">
                      <Link
                        href={detailHref}
                        className="block max-w-[300px] truncate font-semibold text-slate-900 hover:text-[#0f766e] dark:text-slate-100 dark:hover:text-teal-400"
                      >
                        {job.title}
                      </Link>
                      <div className="mt-0.5 max-w-[300px] truncate text-xs text-slate-500 dark:text-slate-400">
                        {[job.vendor_name || job.company, job.location, job.employment_type || "Full Time"]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </td>

                    <td className="px-3 py-3 align-middle">
                      <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                        {isEditable ? (
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {initialsFromName(job.owner_name)}
                          </span>
                        ) : (
                          <span
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                            title="Read-only — outside your edit scope"
                          >
                            <Lock className="h-3 w-3" aria-hidden />
                          </span>
                        )}
                        <span className="max-w-[130px] truncate font-medium">
                          {job.owner_name ? (isMine ? `${job.owner_name} (You)` : job.owner_name) : "Unassigned"}
                        </span>
                      </div>
                    </td>

                    <td className="px-3 py-3 align-middle">
                      <Link href={`/pipeline?job_id=${job.id}`} className="group inline-block">
                        {appTotal === 0 ? (
                          <span className="text-xs text-slate-400 group-hover:text-[#0f766e]">0 applicants</span>
                        ) : (
                          <>
                            <div className="text-xs font-semibold text-slate-900 group-hover:text-[#0f766e] dark:text-slate-100">
                              {appTotal} total
                            </div>
                            {sc ? (
                              <div className="mt-1 flex flex-wrap gap-1 text-[10px] font-medium">
                                {sc.screening > 0 ? (
                                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                                    {sc.screening} Scr
                                  </span>
                                ) : null}
                                {sc.interview > 0 ? (
                                  <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">
                                    {sc.interview} Int
                                  </span>
                                ) : null}
                                {sc.selected > 0 ? (
                                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                                    {sc.selected} Sel
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                          </>
                        )}
                      </Link>
                    </td>

                    <td className="px-3 py-3 text-center align-middle text-xs font-semibold text-slate-800 dark:text-slate-200">
                      {job.open_positions ?? 1}
                    </td>

                    <td className="px-3 py-3 align-middle">
                      {isEditable ? (
                        <select
                          value={job.status}
                          aria-label={`Status for ${job.title}`}
                          onChange={(e) => onInlineStatusChange(job, e.target.value)}
                          className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold outline-none focus:ring-2 focus:ring-[#0f766e]/25 ${jobStatusPillClass(
                            job.status
                          )}`}
                        >
                          {jobStatusOptionsForSelect(job.status).map((s) => (
                            <option key={s} value={s} className="bg-white text-slate-900">
                              {s}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-1 text-[11px] font-semibold ${jobStatusPillClass(
                            job.status
                          )}`}
                        >
                          {job.status}
                        </span>
                      )}
                    </td>

                    <td
                      className="px-3 py-3 align-middle text-xs"
                      title={formatIstDateTimeTooltip(job.created_at, "Created")}
                    >
                      {isHighRisk && risk ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300">
                          <AlertTriangle className="h-3 w-3" aria-hidden />
                          High {Math.round(risk.risk_score)} · {ageDays}d
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {ageDays}d
                        </span>
                      )}
                      <div className="mt-1 whitespace-nowrap text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        Added {formatShortDate(job.created_at)}
                      </div>
                    </td>

                    <td className="px-4 py-3 text-right align-middle">
                      <div className="relative inline-flex items-center justify-end gap-1.5" ref={openMenuId === job.id ? menuRef : null}>
                        <Link
                          href={`/pipeline?job_id=${job.id}`}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          Pipeline
                        </Link>
                        <button
                          type="button"
                          onClick={() => onMatch(job)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          Match
                        </button>
                        <button
                          type="button"
                          onClick={() => onPreviewJd(job)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          JD
                        </button>
                        <button
                          type="button"
                          aria-label={`More actions for ${job.title}`}
                          aria-expanded={openMenuId === job.id}
                          onClick={() => setOpenMenuId((cur) => (cur === job.id ? null : job.id))}
                          className="rounded-lg border border-slate-200 bg-white p-1 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <MoreVertical className="h-3.5 w-3.5" aria-hidden />
                        </button>

                        {openMenuId === job.id ? (
                          <div className="absolute right-0 top-full z-30 mt-1 w-48 rounded-xl border border-slate-200 bg-white p-1.5 text-left shadow-xl dark:border-slate-700 dark:bg-slate-900">
                            <Link
                              href={detailHref}
                              onClick={() => setOpenMenuId(null)}
                              className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <ExternalLink className="h-3.5 w-3.5 opacity-70" aria-hidden />
                              Open details
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                onCopyCareersLink(job);
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Copy className="h-3.5 w-3.5 opacity-70" aria-hidden />
                              Copy careers link
                            </button>
                            {isEditable ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    onEdit(job);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  <Pencil className="h-3.5 w-3.5 opacity-70" aria-hidden />
                                  Edit job
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    onClone(job);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  <Copy className="h-3.5 w-3.5 opacity-70" aria-hidden />
                                  Clone as draft
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    onSendJd(job);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  <Mail className="h-3.5 w-3.5 opacity-70" aria-hidden />
                                  Send JD by email
                                </button>
                                {job.status !== "Closed" ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onArchiveClose(job);
                                    }}
                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                                  >
                                    <Archive className="h-3.5 w-3.5 opacity-70" aria-hidden />
                                    Archive / Close
                                  </button>
                                ) : null}
                                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    onDelete(job);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                                >
                                  <Trash2 className="h-3.5 w-3.5 opacity-70" aria-hidden />
                                  Delete permanently
                                </button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/50 px-4 py-3 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/30 dark:text-slate-400">
        <div>
          Showing <span className="font-semibold text-slate-900 dark:text-slate-100">{startRow}–{endRow}</span> of{" "}
          <span className="font-semibold text-slate-900 dark:text-slate-100">{totalCount}</span>
        </div>

        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-1.5">
            <span>Rows:</span>
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          </label>

          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onPageChange(Math.max(1, page - 1))}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              aria-label="Previous page"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
            </button>
            <span className="px-2 font-semibold text-slate-800 dark:text-slate-200">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              aria-label="Next page"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
