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
  const [draftNums, setDraftNums] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: "success" | "error" } | null>(null);

  useEffect(() => {
    if (data?.settings && !dirty) {
      setForm(data.settings);
      setDraftNums({
        default_duration_minutes: String(data.settings.default_duration_minutes),
        default_question_count: String(data.settings.default_question_count),
        video_retention_count: String(data.settings.video_retention_count),
        tab_switch_warning_limit: String(data.settings.tab_switch_warning_limit),
        look_away_warning_limit: String(data.settings.look_away_warning_limit),
      });
    }
  }, [data, dirty]);

  function setNumField(
    key:
      | "default_duration_minutes"
      | "default_question_count"
      | "video_retention_count"
      | "tab_switch_warning_limit"
      | "look_away_warning_limit",
    raw: string
  ) {
    setDirty(true);
    setDraftNums((prev) => ({ ...prev, [key]: raw }));
    const parsed = Number(raw);
    if (form && raw.trim() !== "" && Number.isFinite(parsed)) {
      setForm({ ...form, [key]: parsed });
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    const payload = {
      ...form,
      default_duration_minutes: Number(draftNums.default_duration_minutes ?? form.default_duration_minutes),
      default_question_count: Number(draftNums.default_question_count ?? form.default_question_count),
      video_retention_count: Number(draftNums.video_retention_count ?? form.video_retention_count),
      tab_switch_warning_limit: Number(draftNums.tab_switch_warning_limit ?? form.tab_switch_warning_limit),
      look_away_warning_limit: Number(draftNums.look_away_warning_limit ?? form.look_away_warning_limit),
    };
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetchJson<{ settings: SettingsPayload["settings"]; user_message?: string }>(
        "/api/ai-interviews/settings",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      setForm(res.settings);
      setDirty(false);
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
    return <div className="rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-6 text-sm text-[var(--ats-text-muted)]">Loading settings…</div>;
  }

  return (
    <form onSubmit={save} className="space-y-4 rounded-2xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-6 shadow-sm">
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
            onChange={(e) => { setDirty(true); setForm({ ...form, default_interview_mode: e.target.value as "ADAPTIVE" | "FIXED" }); }}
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
            required
            className={UI.input}
            value={draftNums.default_duration_minutes ?? String(form.default_duration_minutes)}
            onChange={(e) => setNumField("default_duration_minutes", e.target.value)}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Default maximum questions</span>
          <input
            type="number"
            min={1}
            max={20}
            required
            className={UI.input}
            value={draftNums.default_question_count ?? String(form.default_question_count)}
            onChange={(e) => setNumField("default_question_count", e.target.value)}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Recording retention count</span>
          <input
            type="number"
            min={0}
            max={100}
            required
            className={UI.input}
            value={draftNums.video_retention_count ?? String(form.video_retention_count)}
            onChange={(e) => setNumField("video_retention_count", e.target.value)}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Tab-switch warning threshold</span>
          <input
            type="number"
            min={1}
            max={50}
            required
            className={UI.input}
            value={draftNums.tab_switch_warning_limit ?? String(form.tab_switch_warning_limit)}
            onChange={(e) => setNumField("tab_switch_warning_limit", e.target.value)}
          />
        </label>
        <label className="block text-sm">
          <span className={UI.label}>Looking-away warning threshold</span>
          <input
            type="number"
            min={1}
            max={50}
            required
            className={UI.input}
            value={draftNums.look_away_warning_limit ?? String(form.look_away_warning_limit)}
            onChange={(e) => setNumField("look_away_warning_limit", e.target.value)}
          />
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className={UI.label}>Adaptive coverage note</span>
          <input
            type="text"
            maxLength={240}
            className={UI.input}
            value={form.adaptive_coverage}
            onChange={(e) => { setDirty(true); setForm({ ...form, adaptive_coverage: e.target.value }); }}
          />
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className={UI.label}>Difficulty progression policy</span>
          <input
            type="text"
            maxLength={240}
            className={UI.input}
            value={form.difficulty_progression}
            onChange={(e) => { setDirty(true); setForm({ ...form, difficulty_progression: e.target.value }); }}
          />
        </label>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-[var(--ats-border)] pt-4">
        <span className="text-xs text-[var(--ats-text-muted)]">
          {form.updated_at ? `Last updated ${new Date(form.updated_at).toLocaleString()}` : "Using default baseline"}
        </span>
        <button type="submit" disabled={saving} className={UI.primaryButton}>
          {saving ? "Saving…" : "Save settings"}
        </button>
      </div>
    </form>
  );
}
