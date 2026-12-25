"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, Link2, Lock, Plus, Trash2 } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";
import { formatInAtsTimezone, kolkataLocalToUtcIso } from "@/lib/timezones";

type BookingLinkRow = {
  id: number;
  application_id: number;
  duration_minutes: number;
  slot_options: string[];
  booked_slot_at?: string | null;
  status: "open" | "booked" | "cancelled" | "expired";
  expires_at: string;
  created_at: string;
};

const MAX_SLOTS = 12;

function localInputToKolkataIso(raw: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(raw.trim());
  if (!m) return null;
  return kolkataLocalToUtcIso(m[1], m[2]);
}

export default function SelfSchedulePanel({
  applicationId,
  canEdit = true,
}: {
  applicationId: number;
  canEdit?: boolean;
}) {
  const [slots, setSlots] = useState<string[]>(["", "", ""]);
  const [duration, setDuration] = useState("45");
  const [expiresDays, setExpiresDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [existingLinks, setExistingLinks] = useState<BookingLinkRow[]>([]);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    setLoadingLinks(true);
    try {
      const res = await apiFetchJson<{ links?: BookingLinkRow[] }>(
        `/api/interviews/booking-links?application_id=${encodeURIComponent(String(applicationId))}`,
      );
      setExistingLinks(Array.isArray(res.links) ? res.links : []);
    } catch {
      setExistingLinks([]);
    } finally {
      setLoadingLinks(false);
    }
  }, [applicationId]);

  useEffect(() => {
    setSlots(["", "", ""]);
    setGeneratedUrl(null);
    setCopied(false);
    setErr(null);
    void loadLinks();
  }, [applicationId, loadLinks]);

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setErr(null);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr("Could not copy automatically. Please copy the link manually.");
    }
  }

  async function generateLink() {
    if (!canEdit) return;
    const nowMs = Date.now();
    const parsedSlots: string[] = [];
    for (const raw of slots) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const iso = localInputToKolkataIso(trimmed);
      if (!iso) {
        setErr("One or more date/time slots are invalid.");
        return;
      }
      if (Date.parse(iso) <= nowMs) {
        setErr("All self-scheduling slots must be in the future (IST).");
        return;
      }
      parsedSlots.push(iso);
    }
    const uniqueSlots = Array.from(new Set(parsedSlots)).sort();
    if (uniqueSlots.length === 0) {
      setErr("Add at least one future date/time slot in IST.");
      return;
    }

    const days = Math.min(30, Math.max(1, Number(expiresDays) || 7));
    setBusy(true);
    setErr(null);
    setCopied(false);
    try {
      const res = await apiFetchJson<{ path: string }>("/api/interviews/booking-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          application_id: applicationId,
          duration_minutes: Number(duration) || 45,
          expires_days: days,
          slots: uniqueSlots,
        }),
      });
      setGeneratedUrl(`${window.location.origin}${res.path}`);
      void loadLinks();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not generate link.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeLink(linkId: number) {
    if (!canEdit) return;
    if (!window.confirm("Revoke this open booking link? The candidate will no longer be able to use it.")) return;
    setRevokingId(linkId);
    setErr(null);
    try {
      await apiFetchJson(`/api/interviews/booking-links?id=${encodeURIComponent(String(linkId))}`, {
        method: "DELETE",
      });
      setExistingLinks((prev) => prev.map((l) => (l.id === linkId ? { ...l, status: "cancelled" } : l)));
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not revoke booking link.");
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#0d3b38]">
          <Link2 className="h-4 w-4 text-[#0f766e]" />
          Candidate Self-Scheduling Link
          {!canEdit ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600">
              <Lock className="h-2.5 w-2.5" /> Read-only
            </span>
          ) : null}
        </div>
        <span className="text-[11px] font-medium text-slate-500">All slots are in IST</span>
      </div>

      {canEdit ? (
        <>
          <div className="space-y-2">
            {slots.map((slotVal, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <label htmlFor={`self-sched-slot-${applicationId}-${idx}`} className="w-14 shrink-0 text-[11px] font-medium text-slate-600">
                  Slot {idx + 1}
                </label>
                <input
                  id={`self-sched-slot-${applicationId}-${idx}`}
                  type="datetime-local"
                  value={slotVal}
                  onChange={(e) =>
                    setSlots((prev) => prev.map((item, i) => (i === idx ? e.target.value : item)))
                  }
                  className="flex-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-xs focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                />
                {slots.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`Remove slot ${idx + 1}`}
                    onClick={() => setSlots((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-lg border border-[#e2e8f0] bg-white p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            ))}
            {slots.length < MAX_SLOTS ? (
              <button
                type="button"
                onClick={() => setSlots((prev) => [...prev, ""])}
                className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[#0f766e]/40 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-50"
              >
                <Plus className="h-3 w-3" /> Add slot ({slots.length}/{MAX_SLOTS})
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:max-w-xs">
            <label className="text-[11px]">
              <span className="font-medium text-slate-600">Duration</span>
              <select
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#e2e8f0] bg-white px-2 py-1.5 text-xs focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
              >
                <option value="30">30 mins</option>
                <option value="45">45 mins</option>
                <option value="60">60 mins</option>
                <option value="90">90 mins</option>
              </select>
            </label>
            <label className="text-[11px]">
              <span className="font-medium text-slate-600">Expires in (days)</span>
              <input
                type="number"
                min={1}
                max={30}
                value={expiresDays}
                onChange={(e) => setExpiresDays(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#e2e8f0] bg-white px-2 py-1.5 text-xs focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-rose-600" role={err ? "alert" : undefined}>
              {err || ""}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void generateLink()}
              className="rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0d5f59] disabled:opacity-50"
            >
              {busy ? "Creating…" : "Create booking link"}
            </button>
          </div>
        </>
      ) : null}

      {generatedUrl ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          <code className="truncate font-mono text-[11px]">{generatedUrl}</code>
          <button
            type="button"
            onClick={() => void copyUrl(generatedUrl)}
            aria-label="Copy booking URL"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied!" : "Copy"}
          </button>
        </div>
      ) : null}

      <div className="border-t border-[#e2e8f0] pt-3">
        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          Recent booking links
        </div>
        {loadingLinks ? (
          <div className="text-xs text-slate-500">Loading links…</div>
        ) : existingLinks.length === 0 ? (
          <div className="text-xs text-slate-500">No self-scheduling links created yet.</div>
        ) : (
          <ul className="space-y-2">
            {existingLinks.slice(0, 6).map((l) => {
              const expired = l.status === "open" && Date.parse(l.expires_at) <= Date.now();
              const effectiveStatus = expired ? "expired" : l.status;
              const badgeClass =
                effectiveStatus === "booked"
                  ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
                  : effectiveStatus === "open"
                    ? "bg-teal-50 text-[#0f766e] ring-teal-200"
                    : "bg-slate-100 text-slate-600 ring-slate-200";
              return (
                <li
                  key={l.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ring-1 ${badgeClass}`}>
                        {effectiveStatus}
                      </span>
                      <span className="font-medium text-slate-700">
                        {l.duration_minutes}m · {Array.isArray(l.slot_options) ? l.slot_options.length : 0} slot(s)
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {l.booked_slot_at
                        ? `Booked for ${formatInAtsTimezone(l.booked_slot_at)} IST`
                        : `Expires ${formatInAtsTimezone(l.expires_at)} IST`}
                    </div>
                  </div>
                  {canEdit && effectiveStatus === "open" ? (
                    <button
                      type="button"
                      disabled={revokingId === l.id}
                      onClick={() => void revokeLink(l.id)}
                      className="rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      {revokingId === l.id ? "Revoking…" : "Revoke"}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
