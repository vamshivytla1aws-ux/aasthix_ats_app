"use client";

import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { X } from "lucide-react";
import { normalizeResumeLink } from "@/lib/resumeLink";
import { UI } from "@/lib/ui";

export type CompareCandidate = {
  id: number;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  location?: string | null;
  skills?: string | null;
  domain_tags?: string[] | string | null;
  status?: string | null;
  resume_url?: string | null;
};

function formatSkills(skills: CompareCandidate["skills"]): string[] {
  if (!skills) return [];
  return String(skills)
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatTags(tags: CompareCandidate["domain_tags"]): string[] {
  if (!tags) return [];
  if (Array.isArray(tags)) return tags.map(String).filter(Boolean);
  return String(tags)
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function CandidateCompareModal({
  open,
  candidates,
  onClose,
}: {
  open: boolean;
  candidates: CompareCandidate[];
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || candidates.length === 0 || typeof document === "undefined") return null;

  const skillSets = candidates.map((c) => new Set(formatSkills(c.skills).map((s) => s.toLowerCase())));
  const commonSkills =
    skillSets.length >= 2
      ? Array.from(skillSets[0]).filter((skill) => skillSets.every((set) => set.has(skill)))
      : [];

  return createPortal(
    <div
      className="fixed inset-0 z-[var(--ats-layer-dialog,120)] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Compare candidates"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Compare candidates ({candidates.length})
            </h2>
            {commonSkills.length > 0 ? (
              <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-400">
                Shared skills: {commonSkills.slice(0, 8).join(", ")}
              </p>
            ) : (
              <p className="mt-0.5 text-xs text-slate-500">Side-by-side overview of selected profiles.</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close comparison"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-5">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr>
                <th className="w-36 border-b border-slate-200 pb-3 pr-4 text-left text-xs font-semibold uppercase tracking-wide text-slate-400 dark:border-slate-700">
                  Field
                </th>
                {candidates.map((c) => (
                  <th
                    key={c.id}
                    className="border-b border-slate-200 pb-3 pr-4 text-left align-top dark:border-slate-700"
                  >
                    <Link
                      href={`/candidates/${c.id}`}
                      onClick={onClose}
                      className="text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-400"
                    >
                      {c.full_name}
                    </Link>
                    <div className="mt-0.5 text-xs font-normal text-slate-500">{c.status || "Active"}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              <tr>
                <td className="py-3 pr-4 text-xs font-semibold text-slate-500">Location</td>
                {candidates.map((c) => (
                  <td key={c.id} className="py-3 pr-4 text-xs text-slate-800 dark:text-slate-200">
                    {c.location || "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-4 text-xs font-semibold text-slate-500">Email</td>
                {candidates.map((c) => (
                  <td key={c.id} className="py-3 pr-4 text-xs text-slate-800 dark:text-slate-200">
                    {c.email || "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-4 text-xs font-semibold text-slate-500">Phone</td>
                {candidates.map((c) => (
                  <td key={c.id} className="py-3 pr-4 text-xs text-slate-800 dark:text-slate-200">
                    {c.phone || "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-4 align-top text-xs font-semibold text-slate-500">Skills</td>
                {candidates.map((c) => {
                  const skills = formatSkills(c.skills);
                  return (
                    <td key={c.id} className="py-3 pr-4 align-top">
                      {skills.length ? (
                        <div className="flex flex-wrap gap-1">
                          {skills.slice(0, 14).map((skill) => {
                            const shared = commonSkills.includes(skill.toLowerCase());
                            return (
                              <span
                                key={skill}
                                className={[
                                  "rounded-md px-1.5 py-0.5 text-[11px]",
                                  shared
                                    ? "bg-emerald-100 font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
                                ].join(" ")}
                              >
                                {skill}
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-3 pr-4 align-top text-xs font-semibold text-slate-500">Domain tags</td>
                {candidates.map((c) => {
                  const tags = formatTags(c.domain_tags);
                  return (
                    <td key={c.id} className="py-3 pr-4 align-top text-xs">
                      {tags.length ? tags.join(", ") : "—"}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-3 pr-4 text-xs font-semibold text-slate-500">Resume</td>
                {candidates.map((c) => {
                  const link = c.resume_url ? normalizeResumeLink(c.resume_url) || c.resume_url : null;
                  return (
                    <td key={c.id} className="py-3 pr-4 text-xs">
                      {link ? (
                        <a
                          href={link}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                        >
                          Open resume
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>

        <div className="flex justify-end border-t border-slate-200 px-5 py-3 dark:border-slate-700">
          <button type="button" onClick={onClose} className={UI.secondaryButton + " py-1.5 text-xs"}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
