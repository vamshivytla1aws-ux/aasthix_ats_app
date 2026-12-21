"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Calendar, CheckCircle2 } from "lucide-react";

type ScheduleData = {
  candidate_first_name: string;
  job_title: string;
  job_company: string;
  duration_minutes: number;
  slots: string[];
  status: "open" | "booked" | "cancelled" | "expired";
  booked_slot_at?: string | null;
};

export default function CandidateSelfSchedulePage() {
  const params = useParams<{ token: string }>();
  const token = String(params?.token || "");
  const [data, setData] = useState<ScheduleData | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string>("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    const res = await fetch(`/api/schedule/${encodeURIComponent(token)}`, { cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json?.error || "Booking link unavailable.");
      return;
    }
    setData(json as ScheduleData);
  }

  useEffect(() => {
    if (token) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function confirmBooking() {
    if (!selectedSlot) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/schedule/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slot: selectedSlot, email }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error || "Could not book slot.");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-2 text-indigo-700">
          <Calendar className="h-5 w-5" />
          <span className="text-xs font-semibold uppercase tracking-wider">Interview Self-Scheduling</span>
        </div>

        {error ? <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}

        {!data ? (
          !error ? <p className="mt-4 text-sm text-slate-500">Loading available slots…</p> : null
        ) : data.status === "booked" ? (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Interview confirmed!
            </div>
            <p className="mt-1 text-xs">
              {data.job_title} at {data.job_company} ·{" "}
              {data.booked_slot_at
                ? new Date(data.booked_slot_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST"
                : ""}
            </p>
          </div>
        ) : data.status !== "open" ? (
          <p className="mt-4 text-sm text-slate-600">This scheduling link is {data.status}.</p>
        ) : (
          <div className="mt-4 space-y-4">
            <div>
              <h1 className="text-xl font-semibold text-slate-900">Hi {data.candidate_first_name}</h1>
              <p className="mt-1 text-sm text-slate-600">
                Choose a {data.duration_minutes}-minute slot for <strong>{data.job_title}</strong> ({data.job_company}).
              </p>
            </div>
            <div className="space-y-2">
              {data.slots.map((slot) => {
                const label = new Date(slot).toLocaleString("en-IN", {
                  weekday: "short",
                  day: "2-digit",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "Asia/Kolkata",
                });
                const active = selectedSlot === slot;
                return (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => setSelectedSlot(slot)}
                    className={[
                      "w-full rounded-xl border px-4 py-2.5 text-left text-sm font-medium transition",
                      active
                        ? "border-indigo-600 bg-indigo-50 text-indigo-900"
                        : "border-slate-200 hover:bg-slate-50",
                    ].join(" ")}
                  >
                    {label} IST
                  </button>
                );
              })}
            </div>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Confirm your email (optional)"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={!selectedSlot || busy}
              onClick={() => void confirmBooking()}
              className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {busy ? "Booking…" : "Confirm interview slot"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
