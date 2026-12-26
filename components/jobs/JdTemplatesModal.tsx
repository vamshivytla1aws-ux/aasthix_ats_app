"use client";

import React, { useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import useSWR from "swr";
import { FileText, Loader2, Plus, Trash2, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import ViewportPortal from "@/components/ui/ViewportPortal";
import { EMPLOYMENT_TYPES, type JdTemplateItem } from "@/components/jobs/jobTypes";

export default function JdTemplatesModal({
  open,
  canManage,
  onClose,
  onJobCreated,
  onUseTemplate,
}: {
  open: boolean;
  canManage: boolean;
  onClose: () => void;
  onJobCreated: () => void;
  onUseTemplate?: (tpl: JdTemplateItem) => void;
}) {
  const { data, error, isLoading, mutate } = useSWR<{ templates: JdTemplateItem[] }>(
    open ? "/api/jobs/templates" : null,
    dashboardFetcher,
    { revalidateOnFocus: false }
  );
  const [title, setTitle] = useState("");
  const [department, setDepartment] = useState("");
  const [employmentType, setEmploymentType] = useState("Full Time");
  const [experience, setExperience] = useState("");
  const [description, setDescription] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  if (!open) return null;

  async function saveTemplate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetchJson("/api/jobs/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          department,
          employment_type: employmentType,
          experience_requirement: experience,
          description,
        }),
      });
      setTitle("");
      setDepartment("");
      setExperience("");
      setDescription("");
      setFeedback({ text: "Template saved.", tone: "ok" });
      await mutate();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Could not save template.", tone: "err" });
    } finally {
      setBusy(false);
    }
  }

  async function handleUseTemplate(tpl: JdTemplateItem) {
    if (onUseTemplate) {
      onUseTemplate(tpl);
      onClose();
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetchJson("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: tpl.title,
          company: tpl.department || "Internal",
          location: "Hybrid",
          status: "Draft",
          employment_type: tpl.employment_type,
          experience_requirement: tpl.experience_requirement,
          description: tpl.description,
        }),
      });
      onJobCreated();
      onClose();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Could not create job from template.", tone: "err" });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(tpl: JdTemplateItem) {
    if (!(await appConfirm(`Delete JD template "${tpl.title}"?`))) return;
    setDeletingId(tpl.id);
    setFeedback(null);
    try {
      await apiFetchJson(`/api/jobs/templates?id=${tpl.id}`, { method: "DELETE" });
      setFeedback({ text: "Template deleted.", tone: "ok" });
      await mutate();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Could not delete template.", tone: "err" });
    } finally {
      setDeletingId(null);
    }
  }

  const templates = data?.templates || [];

  return (
    <ViewportPortal onClose={onClose} busy={busy}>
      <div
        className="fixed inset-0 z-[var(--ats-layer-dialog,50)] flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-label="JD Templates Library"
      >
        <button type="button" className="absolute inset-0 bg-slate-950/45" aria-label="Close" data-viewport-close />
        <div className="relative z-10 flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
            <div className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-slate-100">
              <FileText className="h-4 w-4 text-[#0f766e]" aria-hidden />
              JD Templates Library
            </div>
            <button
              type="button"
              data-viewport-close
              disabled={busy}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {canManage ? (
              <form
                onSubmit={saveTemplate}
                className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-700 dark:bg-slate-800/40"
              >
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  New JD template
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Role title"
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    required
                  />
                  <input
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="Department / Client"
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <select
                    value={employmentType}
                    onChange={(e) => setEmploymentType(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {EMPLOYMENT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <input
                    value={experience}
                    onChange={(e) => setExperience(e.target.value)}
                    placeholder="Experience (e.g., 3–6 yrs)"
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Standard job description..."
                  className="min-h-[90px] w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  required
                />
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={
                      feedback?.tone === "err"
                        ? "text-xs text-rose-600 dark:text-rose-400"
                        : "text-xs text-emerald-700 dark:text-emerald-400"
                    }
                  >
                    {feedback?.text || ""}
                  </span>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
                    Save template
                  </button>
                </div>
              </form>
            ) : null}

            <div className="space-y-2.5">
              {isLoading ? (
                <div className="flex items-center justify-center py-8 text-sm text-slate-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
                  Loading templates…
                </div>
              ) : error ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                  Failed to load JD templates.
                </div>
              ) : templates.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">No JD templates saved yet.</p>
              ) : (
                templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900/60"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tpl.title}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {[tpl.department, tpl.employment_type, tpl.experience_requirement].filter(Boolean).join(" · ")}
                        </div>
                      </div>
                      {canManage ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy || deletingId === tpl.id}
                            onClick={() => void handleUseTemplate(tpl)}
                            className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-[#0f766e] hover:bg-teal-100 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300"
                          >
                            Use template
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === tpl.id}
                            aria-label={`Delete template ${tpl.title}`}
                            onClick={() => void handleDelete(tpl)}
                            className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : null}
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs text-slate-600 dark:text-slate-300">{tpl.description}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </ViewportPortal>
  );
}
