"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ArrowUpDown, Briefcase, ExternalLink, Eye, Lock, Phone } from "lucide-react";
import RowActionsMenu, { type RowActionItem } from "@/components/enterprise/RowActionsMenu";
import { normalizeResumeLink } from "@/lib/resumeLink";
import { formatIstDateTimeTooltip, formatShortDate } from "@/components/jobs/jobTypes";

export type CandidateRow = {
  id: number;
  full_name: string;
  email: string;
  phone?: string | null;
  created_at?: string | null;
  linkedin_url?: string | null;
  website_url?: string | null;
  location?: string | null;
  resume_url?: string | null;
  skills?: string | null;
  domain_tags?: string[] | null;
  applied_companies?: string | null;
  applied_job_titles?: string | null;
  applied_company_names?: string | null;
  latest_application_id?: number | null;
  latest_stage?: string | null;
  latest_job_title?: string | null;
  current_salary?: number | null;
  expected_salary?: number | null;
  notice_period?: string | null;
  expected_percentage?: number | null;
  status?: "Active" | "Placed" | string | null;
  source?: string | null;
  can_edit?: boolean;
};

const STAGE_BADGE: Record<string, string> = {
  Applied: "border-slate-200 bg-slate-100 text-slate-700",
  Screening: "border-amber-200 bg-amber-50 text-amber-800",
  "Screening Failed": "border-orange-200 bg-orange-50 text-orange-800",
  Interview: "border-sky-200 bg-sky-50 text-sky-800",
  Selected: "border-emerald-200 bg-emerald-50 text-emerald-800",
  Rejected: "border-rose-200 bg-rose-50 text-rose-800",
};

function displayName(c: CandidateRow): string {
  const n = (c.full_name || "").trim();
  if (n) return n;
  return (c.email || "").split("@")[0]?.replace(/[._-]+/g, " ").trim() || `Candidate #${c.id}`;
}

export default function CandidatesTable({
  rows,
  selectedIds,
  canManage,
  onToggleOne,
  onTogglePage,
  onEdit,
  onDelete,
  onAddToJob,
  sort = "recent",
  onToggleAddedSort,
}: {
  rows: CandidateRow[];
  selectedIds: Set<number>;
  canManage: boolean;
  onToggleOne: (id: number) => void;
  onTogglePage: (ids: number[], selectAll: boolean) => void;
  onEdit: (c: CandidateRow) => void;
  onDelete: (c: CandidateRow) => void;
  onAddToJob: (c: CandidateRow) => void;
  sort?: string;
  onToggleAddedSort?: () => void;
}) {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return rows.slice(start, start + pageSize);
  }, [rows, safePage, pageSize]);

  const editablePageIds = paged.filter((c) => canManage && c.can_edit !== false).map((c) => c.id);
  const allPageSelected = editablePageIds.length > 0 && editablePageIds.every((id) => selectedIds.has(id));

  function buildActions(c: CandidateRow): RowActionItem[] {
    const editable = canManage && c.can_edit !== false;
    const items: RowActionItem[] = [
      { type: "link", label: "View profile", href: `/candidates/${c.id}` },
    ];
    if (c.latest_application_id) {
      items.push({
        type: "link",
        label: "Open in Pipeline",
        href: `/pipeline?application=${c.latest_application_id}`,
      });
    }
    if (editable) {
      items.push({ type: "button", label: "Edit profile", onClick: () => onEdit(c) });
      items.push({ type: "button", label: "Add to job…", onClick: () => onAddToJob(c) });
      items.push({ type: "button", label: "Delete", danger: true, onClick: () => onDelete(c) });
    }
    return items;
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1060px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <th className="w-11 px-4 py-3">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]/40 disabled:opacity-40"
                  checked={allPageSelected}
                  disabled={editablePageIds.length === 0}
                  onChange={() => onTogglePage(editablePageIds, !allPageSelected)}
                  aria-label="Select editable rows on this page"
                />
              </th>
              <th className="px-3 py-3">Candidate</th>
              <th className="px-3 py-3">Skills</th>
              <th className="px-3 py-3">Location</th>
              <th className="px-3 py-3">Latest Job / Stage</th>
              <th className="px-3 py-3">Resume</th>
              <th className="px-3 py-3">Source</th>
              <th className="w-28 px-3 py-3">
                {onToggleAddedSort ? (
                  <button
                    type="button"
                    onClick={onToggleAddedSort}
                    className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-[#0f766e]"
                    title="Sort by date added (latest / oldest)"
                  >
                    Added
                    {sort === "recent" ? (
                      <ArrowDown className="h-3 w-3 text-[#0f766e]" aria-hidden />
                    ) : sort === "oldest" ? (
                      <ArrowUp className="h-3 w-3 text-[#0f766e]" aria-hidden />
                    ) : (
                      <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden />
                    )}
                  </button>
                ) : (
                  "Added"
                )}
              </th>
              <th className="px-3 py-3">Status</th>
              <th className="px-4 py-3 text-right">Quick Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {paged.map((c) => {
              const editable = canManage && c.can_edit !== false;
              const skillsList = (c.skills || "")
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              const resumeHref = c.resume_url ? normalizeResumeLink(c.resume_url) || c.resume_url : null;
              const contactSub = [c.phone, c.email].filter(Boolean).join(" · ");
              const hasApp = Boolean(c.latest_application_id && c.latest_job_title);
              const checked = selectedIds.has(c.id);

              return (
                <tr
                  key={c.id}
                  onClick={() => router.push(`/candidates/${c.id}`)}
                  className={[
                    "cursor-pointer transition hover:bg-slate-50/80",
                    checked ? "bg-teal-50/40" : "",
                  ].join(" ")}
                >
                  <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-slate-300 text-[#0f766e] focus:ring-[#0f766e]/40 disabled:opacity-40"
                      checked={checked}
                      disabled={!editable}
                      title={editable ? `Select ${displayName(c)}` : "Read-only: owned by another recruiter"}
                      onChange={() => editable && onToggleOne(c.id)}
                      aria-label={`Select ${displayName(c)}`}
                    />
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Link
                        href={`/candidates/${c.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="font-semibold text-slate-900 hover:text-[#0f766e] hover:underline"
                      >
                        {displayName(c)}
                      </Link>
                      {!editable ? (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600"
                          title="Read-only: owned by another recruiter"
                        >
                          <Lock className="h-2.5 w-2.5" aria-hidden /> Locked
                        </span>
                      ) : null}
                    </div>
                    {contactSub ? (
                      <div className="mt-0.5 max-w-[260px] truncate text-xs text-slate-500" title={contactSub}>
                        {contactSub}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-3">
                    {skillsList.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {skillsList.slice(0, 2).map((sk) => (
                          <span key={sk} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700">
                            {sk}
                          </span>
                        ))}
                        {skillsList.length > 2 ? (
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">
                            +{skillsList.length - 2}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-xs text-slate-700">
                    <span className="block max-w-[140px] truncate">{c.location || "—"}</span>
                  </td>
                  <td className="px-3 py-3">
                    {hasApp ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="max-w-[160px] truncate text-xs font-medium text-slate-800" title={c.latest_job_title || ""}>
                          {c.latest_job_title}
                        </span>
                        {c.latest_stage ? (
                          <span
                            className={[
                              "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                              STAGE_BADGE[c.latest_stage] ?? STAGE_BADGE.Applied,
                            ].join(" ")}
                          >
                            {c.latest_stage}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">No application</span>
                    )}
                  </td>
                  <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                    {resumeHref ? (
                      <Link href={`/candidates/${c.id}`} className="text-xs font-semibold text-[#0f766e] hover:underline">
                        Preview
                      </Link>
                    ) : (
                      <span className="text-xs text-slate-400">Missing</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-xs text-slate-600">{c.source || "UI"}</td>
                  <td
                    className="whitespace-nowrap px-3 py-3 text-xs tabular-nums text-slate-600"
                    title={formatIstDateTimeTooltip(c.created_at, "Added")}
                  >
                    {formatShortDate(c.created_at)}
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={[
                        "inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                        c.status === "Placed"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-teal-200 bg-teal-50 text-teal-700",
                      ].join(" ")}
                    >
                      {c.status || "Active"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {c.phone ? (
                        <a
                          href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}
                          title={`Call ${c.phone}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-[#0f766e]"
                        >
                          <Phone className="h-3.5 w-3.5" aria-hidden />
                        </a>
                      ) : null}
                      {!editable ? (
                        <Link
                          href={`/candidates/${c.id}`}
                          title="View read-only profile"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden />
                        </Link>
                      ) : !hasApp ? (
                        <button
                          type="button"
                          onClick={() => onAddToJob(c)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:border-[#0f766e] hover:text-[#0f766e]"
                        >
                          Add to job
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => onAddToJob(c)}
                            title="Add to another job"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-[#0f766e]"
                          >
                            <Briefcase className="h-3.5 w-3.5" aria-hidden />
                          </button>
                          {c.latest_application_id ? (
                            <Link
                              href={`/pipeline?application=${c.latest_application_id}`}
                              title="Open in Pipeline"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-[#0f766e]"
                            >
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                            </Link>
                          ) : null}
                        </>
                      )}
                      <RowActionsMenu ariaLabel={`Actions for ${displayName(c)}`} items={buildActions(c)} />
                    </div>
                  </td>
                </tr>
              );
            })}
            {paged.length === 0 ? (
              <tr>
                <td colSpan={10} className="px-6 py-12 text-center text-sm text-slate-500">
                  No candidates match the current filters.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/50 px-4 py-2.5 text-xs text-slate-600">
        <span>
          Showing {paged.length} of {rows.length} candidates
        </span>
        <div className="flex items-center gap-2">
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
          >
            <option value={25}>25 / page</option>
            <option value={50}>50 / page</option>
            <option value={100}>100 / page</option>
          </select>
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
          >
            Prev
          </button>
          <span className="tabular-nums font-semibold">
            {safePage} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
