"use client";

import React, { useEffect, useState } from "react";
import useSWR from "swr";
import { apiFetchJson } from "@/lib/apiClient";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";

type SettingsPayload = {
  settings: {
    default_interview_mode: "ADAPTIVE" | "FIXED";
    default_duration_minutes: number;
    default_question_count: number;
    tab_switch_warning_limit: number;
    look_away_warning_limit: number;
    video_retention_count: number;
    adaptive_coverage: string;
    difficulty_progression: string;
    updated_at: string | null;
    source: "database" | "default";
  };
};

export default function AiInterviewSettingsForm() {
  const { data, error, isLoading, mutate } = useSWR<SettingsPayload>(
    "/api/ai-interviews/settings",
    dashboardFetcher,
    { revalidateOnFocus: false },
  );
  const [form, setForm] = useState<SettingsPayload["settings"] | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: "success" | "error" } | null>(null);

  useEffect(() => {
    if (data?.settings && !form) setForm(data.settings);
  }, [data, form]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetchJson<{ settings: SettingsPayload["settings"]; user_message?: string }>(
        "/api/ai-interviews/settings",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(form),
        },
      );
      setForm(res.settings);
      await mutate({ settings: res.settings }, { revalidate: false });
      setFeedback({ text: res.user_message || "Settings saved.", tone: "success" });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Failed to save settings.", tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  if (error) {
    return (
      <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        Unable to load AI interview settings.{" "}
        <button type="button" className="underline" onClick={() => void mutate()}>Retry</button>
      </div>
    );
  }
  if (isLoading || !form) {
    return <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">Loading settings…</div>;
  }

  return (
    <form onSubmit={save} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      {form.source === "default" ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Showing environment defaults. Saving stores workspace settings in PostgreSQL (requires migration 0120).
        </div>
      ) : null}
      {feedback ? (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className={`rounded-lg px-3 py-2 text-xs font-medium ${
            feedback.tone === "error" ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm">
          <span className={UI.label}>Default interview mode</span>
          <select
            className={UI.select}
            value={form.default_interview_mode}
            onChange={(e) => setForm({ ...form, default_interview_mode: e.target.value as "ADAPTIVE" | "FIXED" })}
          >
            <option value="ADAPTIVE">Adaptive</option>
            <option value="FIXED">Fixed</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Default duration (minutes)</span>
          <input
            type="number"
            min={5}
            max={180}
            className={UI.input}
            value={form.default_duration_minutes}
            onChange={(e) => setForm({ ...form, default_duration_minutes: Number(e.target.value) || 40 })}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Default maximum questions</span>
          <input
            type="number"
            min={1}
            max={20}
            className={UI.input}
            value={form.default_question_count}
            onChange={(e) => setForm({ ...form, default_question_count: Number(e.target.value) || 7 })}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Recording retention count</span>
          <input
            type="number"
            min={0}
            max={100}
            className={UI.input}
            value={form.video_retention_count}
            onChange={(e) => setForm({ ...form, video_retention_count: Number(e.target.value) || 0 })}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Tab-switch warning threshold</span>
          <input
            type="number"
            min={1}
            max={50}
            className={UI.input}
            value={form.tab_switch_warning_limit}
            onChange={(e) => setForm({ ...form, tab_switch_warning_limit: Number(e.target.value) || 3 })}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Looking-away warning threshold</span>
          <input
            type="number"
            min={1}
            max={50}
            className={UI.input}
            value={form.look_away_warning_limit}
            onChange={(e) => setForm({ ...form, look_away_warning_limit: Number(e.target.value) || 5 })}
          />
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className={UI.label}>Adaptive coverage note</span>
          <input
            type="text"
            maxLength={240}
            className={UI.input}
            value={form.adaptive_coverage}
            onChange={(e) => setForm({ ...form, adaptive_coverage: e.target.value })}
          />
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className={UI.label}>Difficulty progression policy</span>
          <input
            type="text"
            maxLength={240}
            className={UI.input}
            value={form.difficulty_progression}
            onChange={(e) => setForm({ ...form, difficulty_progression: e.target.value })}
          />
        </label>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
        <span className="text-xs text-slate-500">
          {form.updated_at ? `Last updated ${new Date(form.updated_at).toLocaleString()}` : "Using default baseline"}
        </span>
        <button type="submit" disabled={saving} className={UI.primaryButton}>
          {saving ? "Saving…" : "Save settings"}
        </button>
      </div>
    </form>
  );
}
