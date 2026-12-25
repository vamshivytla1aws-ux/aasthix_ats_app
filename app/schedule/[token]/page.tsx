"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { Calendar, CheckCircle2, Clock, Download, Video } from "lucide-react";
import BrandLogo from "@/components/BrandLogo";
import { sanitizeHttpUrl } from "@/lib/security";
import { atsIsoDate, formatAtsTime, formatInAtsTimezone } from "@/lib/timezones";

type ScheduleData = {
  candidate_first_name: string;
  job_title: string;
  job_company: string;
  duration_minutes: number;
  slots: string[];
  status: "open" | "booked" | "cancelled" | "expired";
  booked_slot_at?: string | null;
  meet_link?: string | null;
};

function toIcsUtc(iso: string) {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function escapeIcsText(val: string) {
  return val.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function downloadIcsFile(opts: {
  title: string;
  company: string;
  startIso: string;
  durationMinutes: number;
  meetLink?: string | null;
}) {
  const startMs = Date.parse(opts.startIso);
  if (!Number.isFinite(startMs)) return;
  const endIso = new Date(startMs + opts.durationMinutes * 60_000).toISOString();
  const safeMeet = sanitizeHttpUrl(opts.meetLink);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Aasthix Talent//Interview Scheduling//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:aasthix-${startMs}@aasthix.com`,
    `DTSTAMP:${toIcsUtc(new Date().toISOString())}`,
    `DTSTART:${toIcsUtc(opts.startIso)}`,
    `DTEND:${toIcsUtc(endIso)}`,
    `SUMMARY:${escapeIcsText(`Interview: ${opts.title} (${opts.company})`)}`,
    `DESCRIPTION:${escapeIcsText(
      safeMeet
        ? `Interview for ${opts.title} at ${opts.company}.\nJoin link: ${safeMeet}`
        : `Interview for ${opts.title} at ${opts.company}. Please refer to your email for joining instructions.`,
    )}`,
    ...(safeMeet ? [`LOCATION:${escapeIcsText(safeMeet)}`, `URL:${safeMeet}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `interview-${atsIsoDate(startMs)}.ics`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function CandidateSelfSchedulePage() {
  const params = useParams<{ token: string }>();
  const token = String(params?.token || "");
  const [data, setData] = useState<ScheduleData | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string>("");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [bookedMeetLink, setBookedMeetLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/schedule/${encodeURIComponent(token)}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error || "This booking link is unavailable.");
        return;
      }
      setData(json as ScheduleData);
    } catch {
      setError("Could not reach the scheduling service. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (token) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function confirmBooking() {
    if (!selectedSlot || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/schedule/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slot: selectedSlot, email: email.trim() || undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error || "Could not confirm your selected slot.");
        return;
      }
      if (typeof json?.meet_link === "string" && json.meet_link.trim()) {
        setBookedMeetLink(json.meet_link.trim());
      }
      await load();
    } catch {
      setError("Network error while booking your slot. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const groupedSlots = useMemo(() => {
    const groups = new Map<string, { dayLabel: string; slots: string[] }>();
    for (const slot of data?.slots ?? []) {
      const slotMs = Date.parse(slot);
      if (!Number.isFinite(slotMs)) continue;
      const key = atsIsoDate(slotMs);
      if (!groups.has(key)) {
        groups.set(key, {
          dayLabel: formatInAtsTimezone(slot, {
            weekday: "long",
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: undefined,
            minute: undefined,
          }),
          slots: [],
        });
      }
      groups.get(key)!.slots.push(slot);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [data?.slots]);

  const effectiveMeetLink = sanitizeHttpUrl(bookedMeetLink || data?.meet_link || null);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f5f7f6] px-4 py-10">
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-sm" aria-busy={loading || busy}>
        <div className="flex items-center justify-between gap-3 border-b border-[#e2e8f0] bg-[#0d3b38] px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-white p-1 shadow-sm">
              <BrandLogo size={32} alt="Aasthix Talent" />
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight">Aasthix Talent</div>
              <div className="flex items-center gap-1.5 text-[11px] text-teal-100/90">
                <Calendar className="h-3 w-3" />
                Interview Self-Scheduling
              </div>
            </div>
          </div>
          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-medium text-teal-50">
            IST timezone
          </span>
        </div>

        <div className="p-6">
          {error ? (
            <p role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">
              {error}
            </p>
          ) : null}

          {loading && !data ? (
            <div className="space-y-3 py-4" role="status">
              <div className="h-5 w-44 animate-pulse rounded bg-slate-200" />
              <div className="h-4 w-72 animate-pulse rounded bg-slate-100" />
              <div className="grid grid-cols-2 gap-2 pt-2">
                <div className="h-11 animate-pulse rounded-xl bg-slate-100" />
                <div className="h-11 animate-pulse rounded-xl bg-slate-100" />
              </div>
            </div>
          ) : !data ? null : data.status === "booked" ? (
            <div
              role="status"
              aria-live="polite"
              className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-5 text-emerald-950"
            >
              <div className="flex items-center gap-2 text-base font-semibold text-emerald-900">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                Your interview is confirmed
              </div>
              <div className="space-y-1 text-sm text-emerald-900">
                <div className="font-medium">
                  {data.job_title} · {data.job_company}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-800">
                  <Clock className="h-3.5 w-3.5" />
                  <span>
                    {data.booked_slot_at ? `${formatInAtsTimezone(data.booked_slot_at)} IST` : "Scheduled"} · {data.duration_minutes} mins
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {effectiveMeetLink ? (
                  <a
                    href={effectiveMeetLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#0d5f59]"
                  >
                    <Video className="h-3.5 w-3.5" />
                    Join Google Meet
                  </a>
                ) : null}
                {data.booked_slot_at ? (
                  <button
                    type="button"
                    onClick={() =>
                      downloadIcsFile({
                        title: data.job_title,
                        company: data.job_company,
                        startIso: data.booked_slot_at!,
                        durationMinutes: data.duration_minutes,
                        meetLink: effectiveMeetLink,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 transition hover:bg-emerald-100"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Add to calendar (.ics)
                  </button>
                ) : null}
              </div>
              <p className="text-xs text-emerald-800/90">
                Please join 2–3 minutes early. If you need to reschedule, reply to your recruiter’s email directly.
              </p>
            </div>
          ) : data.status !== "open" ? (
            <div className="space-y-2 rounded-xl border border-[#e2e8f0] bg-[#f5f7f6] p-5 text-sm text-slate-700">
              <div className="font-semibold text-[#0d3b38]">
                {data.status === "expired" ? "This scheduling link has expired" : "This scheduling link has been cancelled"}
              </div>
              <p className="text-xs text-slate-600">
                Please reply to your recruiter at {data.job_company} to request a new booking link with updated time slots.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl font-semibold text-[#0d3b38]">Hi {data.candidate_first_name},</h1>
                <p className="mt-1 text-sm text-slate-600">
                  Choose a <strong className="text-slate-900">{data.duration_minutes}-minute</strong> interview slot for{" "}
                  <strong className="text-slate-900">{data.job_title}</strong> ({data.job_company}).
                </p>
              </div>

              {groupedSlots.length === 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  No upcoming time slots remain on this link. Please contact your recruiter for fresh availability.
                </div>
              ) : (
                <div className="space-y-4" role="radiogroup" aria-label="Available interview slots">
                  {groupedSlots.map(([dayKey, group]) => (
                    <div key={dayKey} className="space-y-2">
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{group.dayLabel}</div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {group.slots.map((slot) => {
                          const active = selectedSlot === slot;
                          return (
                            <button
                              key={slot}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setSelectedSlot(slot)}
                              className={[
                                "flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0f766e]",
                                active
                                  ? "border-[#0f766e] bg-teal-50 text-[#0d3b38] ring-1 ring-[#0f766e]"
                                  : "border-[#e2e8f0] bg-white text-slate-800 hover:border-[#0f766e]/50 hover:bg-[#f5f7f6]",
                              ].join(" ")}
                            >
                              <span>{formatAtsTime(slot)} IST</span>
                              <span className="text-[11px] font-normal text-slate-500">{data.duration_minutes}m</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label htmlFor="candidate-email" className="mb-1 block text-xs font-medium text-slate-700">
                  Confirm your email (optional)
                </label>
                <input
                  id="candidate-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  className="w-full rounded-xl border border-[#e2e8f0] px-3.5 py-2.5 text-sm focus:border-[#0f766e] focus:outline-none focus:ring-1 focus:ring-[#0f766e]"
                />
              </div>

              <button
                type="button"
                disabled={!selectedSlot || busy || groupedSlots.length === 0}
                onClick={() => void confirmBooking()}
                className="w-full rounded-xl bg-[#0f766e] py-2.5 text-sm font-semibold text-white transition hover:bg-[#0d5f59] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? "Confirming your slot…" : "Confirm interview slot"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
