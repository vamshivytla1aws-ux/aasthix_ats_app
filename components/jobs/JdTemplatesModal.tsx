"use client";

import React, { useState } from "react";
import useSWR from "swr";
import { FileText, Plus, Trash2, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

type JdTemplate = {
  id: number;
  title: string;
  department: string | null;
  employment_type: string;
  experience_requirement: string | null;
  description: string;
};

export default function JdTemplatesModal({
  open,
  canManage,
  onClose,
  onJobCreated,
}: {
  open: boolean;
  canManage: boolean;
  onClose: () => void;
  onJobCreated: () => void;
}) {
  const { data, mutate } = useSWR<{ templates: JdTemplate[] }>(
    open ? "/api/jobs/templates" : null,
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  const [title, setTitle] = useState("");
  const [department, setDepartment] = useState("");
  const [employmentType, setEmploymentType] = useState("Full Time");
  const [experience, setExperience] = useState("");
  const [description, setDescription] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  async function saveTemplate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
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
      setMsg("Template saved.");
      await mutate();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not save template.");
    } finally {
      setBusy(false);
    }
  }

  async function createJobFromTemplate(tpl: JdTemplate) {
    setBusy(true);
    setMsg(null);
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
      setMsg(err instanceof Error ? err.message : "Could not create job from template.");
    } finally {
      setBusy(false);
    }
  }

  const templates = data?.templates || [];

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <FileText className="h-4 w-4 text-indigo-600" />
            JD Templates Library
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {canManage ? (
            <form onSubmit={saveTemplate} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">New JD template</div>
              <div className="grid gap-2 sm:grid-cols-2">
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Role title" className={UI.input + " text-xs"} required />
                <input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Department / Client" className={UI.input + " text-xs"} />
                <input value={employmentType} onChange={(e) => setEmploymentType(e.target.value)} placeholder="Full Time / Contract" className={UI.input + " text-xs"} />
                <input value={experience} onChange={(e) => setExperience(e.target.value)} placeholder="Experience (e.g., 3-5 yrs)" className={UI.input + " text-xs"} />
              </div>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Standard job description..." className={UI.input + " min-h-[90px] text-xs"} required />
              <div className="flex items-center justify-between">
                <span className="text-xs text-indigo-700">{msg || ""}</span>
                <button type="submit" disabled={busy} className={UI.primaryButton + " inline-flex items-center gap-1 py-1.5 text-xs"}>
                  <Plus className="h-3.5 w-3.5" /> Save template
                </button>
              </div>
            </form>
          ) : null}

          <div className="space-y-2.5">
            {templates.map((tpl) => (
              <div key={tpl.id} className="rounded-xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{tpl.title}</div>
                    <div className="text-xs text-slate-500">
                      {[tpl.department, tpl.employment_type, tpl.experience_requirement].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  {canManage ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void createJobFromTemplate(tpl)}
                        className={UI.secondaryButton + " py-1 text-xs"}
                      >
                        Use template
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete template ${tpl.title}`}
                        onClick={async () => {
                          await apiFetchJson(`/api/jobs/templates?id=${tpl.id}`, { method: "DELETE" });
                          await mutate();
                        }}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : null}
                </div>
                <p className="mt-2 line-clamp-2 text-xs text-slate-600">{tpl.description}</p>
              </div>
            ))}
            {templates.length === 0 ? (
              <p className="text-center text-sm text-slate-500">No JD templates saved yet.</p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
