"use client";

import React, { useState } from "react";
import { Copy, Link2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { UI } from "@/lib/ui";

export default function SelfSchedulePanel({ applicationId }: { applicationId: number }) {
  const [slot1, setSlot1] = useState("");
  const [slot2, setSlot2] = useState("");
  const [slot3, setSlot3] = useState("");
  const [duration, setDuration] = useState("45");
  const [busy, setBusy] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function generateLink() {
    const slots = [slot1, slot2, slot3]
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => new Date(s).toISOString());
    if (slots.length === 0) {
      setErr("Add at least one available date/time slot.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await apiFetchJson<{ path: string }>("/api/interviews/booking-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          application_id: applicationId,
          duration_minutes: Number(duration) || 45,
          slots,
        }),
      });
      setGeneratedUrl(`${window.location.origin}${res.path}`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not generate link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Link2 className="h-4 w-4 text-indigo-600" />
        Candidate Self-Scheduling Link
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        <input type="datetime-local" value={slot1} onChange={(e) => setSlot1(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs" />
        <input type="datetime-local" value={slot2} onChange={(e) => setSlot2(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs" />
        <input type="datetime-local" value={slot3} onChange={(e) => setSlot3(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs" />
        <select value={duration} onChange={(e) => setDuration(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
          <option value="30">30 mins</option>
          <option value="45">45 mins</option>
          <option value="60">60 mins</option>
        </select>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-rose-600">{err || ""}</span>
        <button type="button" disabled={busy} onClick={() => void generateLink()} className={UI.secondaryButton + " py-1.5 text-xs"}>
          {busy ? "Creating…" : "Create booking link"}
        </button>
      </div>
      {generatedUrl ? (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          <code className="truncate font-mono text-[11px]">{generatedUrl}</code>
          <button type="button" onClick={() => void navigator.clipboard.writeText(generatedUrl)} aria-label="Copy booking URL">
            <Copy className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
