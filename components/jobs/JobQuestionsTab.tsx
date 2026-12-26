"use client";

import React, { useEffect, useState } from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import { Loader2, Plus, Save, Sparkles, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";

export type QuestionCategory = "technical" | "scenario" | "behavioral" | "hr";
export type JobQuestionRow = {
  id?: number;
  category: QuestionCategory;
  question: string;
  reference_answer?: string | null;
  sort_order?: number;
  _localKey?: string;
};

const CATEGORIES: readonly QuestionCategory[] = ["technical", "scenario", "behavioral", "hr"];
let localCounter = 0;

export default function JobQuestionsTab({
  jobId,
  questions,
  loading,
  canManage,
  onMutate,
  onToast,
}: {
  jobId: number;
  questions: JobQuestionRow[];
  loading: boolean;
  canManage: boolean;
  onMutate: () => void | Promise<unknown>;
  onToast: (message: string, variant: "success" | "error") => void;
}) {
  const [draft, setDraft] = useState<JobQuestionRow[] | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);

  useEffect(() => {
    setDraft(null);
  }, [jobId]);

  const rows = draft ?? questions;

  function ensureDraft(): JobQuestionRow[] {
    if (draft) return draft;
    return questions.map((q) => ({ ...q, _localKey: q.id ? `db-${q.id}` : `init-${++localCounter}` }));
  }

  function addQuestion(category: QuestionCategory) {
    const base = ensureDraft();
    setDraft([
      ...base,
      {
        _localKey: `new-${++localCounter}`,
        category,
        question: "",
        reference_answer: "",
        sort_order: base.filter((x) => x.category === category).length + 1,
      },
    ]);
  }

  function updateField(targetKey: string, patch: Partial<JobQuestionRow>) {
    const base = ensureDraft();
    setDraft(
      base.map((item) => {
        const key = item._localKey ?? (item.id ? `db-${item.id}` : "");
        return key === targetKey ? { ...item, ...patch } : item;
      })
    );
  }

  function removeQuestion(targetKey: string) {
    const base = ensureDraft();
    setDraft(
      base.filter((item) => {
        const key = item._localKey ?? (item.id ? `db-${item.id}` : "");
        return key !== targetKey;
      })
    );
  }

  async function saveChanges() {
    if (!draft) return;
    setSaveBusy(true);
    try {
      const payload = draft
        .map((q, idx) => ({
          id: q.id,
          category: q.category,
          question: String(q.question || "").trim(),
          reference_answer: String(q.reference_answer || "").trim(),
          sort_order: idx + 1,
        }))
        .filter((q) => q.question.length > 0);
      await apiFetchJson(`/api/jobs/${jobId}/interview-questions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questions: payload }),
      });
      setDraft(null);
      await onMutate();
      onToast("Interview questions saved (existing feedback preserved).", "success");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Failed to save interview questions.", "error");
    } finally {
      setSaveBusy(false);
    }
  }

  async function generateAi() {
    if (rows.length > 0 && !(await appConfirm("Generate a new AI question set? Existing interviewer feedback will stay preserved.", { confirmLabel: "Generate" }))) {
      return;
    }
    setGenBusy(true);
    try {
      const res = await apiFetchJson<{ generated_mode?: string }>(`/api/jobs/${jobId}/interview-questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      setDraft(null);
      await onMutate();
      onToast(`Interview questions generated (${res.generated_mode || "AI"}).`, "success");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Failed to generate interview questions.", "error");
    } finally {
      setGenBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Interview Questions</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Structured guide with reference answers. Saved edits preserve existing interviewer feedback.
          </p>
        </div>

        {canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            {draft ? (
              <>
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  disabled={saveBusy}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={() => void saveChanges()}
                  disabled={saveBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
                >
                  {saveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Save className="h-3.5 w-3.5" aria-hidden />}
                  Save changes
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => void generateAi()}
              disabled={genBusy || saveBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0d3b38] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0f766e] disabled:opacity-50"
            >
              {genBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Sparkles className="h-3.5 w-3.5" aria-hidden />}
              {genBusy ? "Generating…" : "Generate AI questions"}
            </button>
          </div>
        ) : null}
      </div>

      {loading && !draft ? (
        <div className="h-36 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {CATEGORIES.map((cat) => {
            const items = rows.filter((q) => q.category === cat);
            return (
              <div key={cat} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 dark:border-slate-700 dark:bg-slate-800/30">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {cat} ({items.length})
                  </span>
                  {canManage ? (
                    <button
                      type="button"
                      onClick={() => addQuestion(cat)}
                      className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#0f766e] hover:underline dark:text-teal-400"
                    >
                      <Plus className="h-3 w-3" aria-hidden /> Add
                    </button>
                  ) : null}
                </div>

                <div className="mt-2.5 space-y-2.5">
                  {items.length === 0 ? (
                    <p className="text-xs text-slate-400">No {cat} questions yet.</p>
                  ) : (
                    items.map((q, idx) => {
                      const key = q._localKey ?? (q.id ? `db-${q.id}` : `${cat}-${idx}`);
                      if (!canManage) {
                        return (
                          <div key={key} className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs dark:border-slate-700 dark:bg-slate-900">
                            <div className="font-medium text-slate-900 dark:text-slate-100">{q.question}</div>
                            {q.reference_answer?.trim() ? (
                              <div className="mt-1.5 whitespace-pre-wrap rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <span className="font-semibold">Key points: </span>
                                {q.reference_answer}
                              </div>
                            ) : null}
                          </div>
                        );
                      }
                      return (
                        <div key={key} className="flex items-start gap-1.5 rounded-lg border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
                          <div className="flex-1 space-y-1.5">
                            <textarea
                              value={q.question}
                              onChange={(e) => updateField(key, { question: e.target.value })}
                              placeholder="Question…"
                              className="min-h-[50px] w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                            <textarea
                              value={String(q.reference_answer || "")}
                              onChange={(e) => updateField(key, { reference_answer: e.target.value })}
                              placeholder="Reference answer key points…"
                              className="min-h-[46px] w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] outline-none focus:border-[#0f766e] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => removeQuestion(key)}
                            aria-label="Remove question"
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
