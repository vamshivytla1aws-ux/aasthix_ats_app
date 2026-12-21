"use client";

import React, { useMemo, useState } from "react";
import { UI } from "@/lib/ui";

type GridLeaveRequest = {
  id: number;
  user_id?: number;
  user_name?: string;
  leave_type: "sick" | "casual";
  from_date: string;
  to_date: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
};

type GridHoliday = {
  id: number;
  holiday_date: string;
  holiday_name?: string | null;
};

function currentMonthValue() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export default function TeamLeaveGrid({
  requests,
  holidays,
}: {
  requests: GridLeaveRequest[];
  holidays: GridHoliday[];
}) {
  const [month, setMonth] = useState(currentMonthValue);

  const days = useMemo(() => {
    const [yStr, mStr] = month.split("-");
    const year = Number(yStr) || new Date().getFullYear();
    const mon = Number(mStr) || 1;
    const total = new Date(Date.UTC(year, mon, 0)).getUTCDate();
    return Array.from({ length: total }, (_, idx) => {
      const day = idx + 1;
      const iso = `${year}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const dow = new Date(Date.UTC(year, mon - 1, day)).getUTCDay();
      return { day, iso, weekend: dow === 0 || dow === 6 };
    });
  }, [month]);

  const holidayMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of holidays) {
      map.set(String(h.holiday_date).slice(0, 10), String(h.holiday_name || "Holiday"));
    }
    return map;
  }, [holidays]);

  const monthStart = days[0]?.iso || "";
  const monthEnd = days[days.length - 1]?.iso || "";

  const employees = useMemo(() => {
    const byName = new Map<string, GridLeaveRequest[]>();
    for (const r of requests) {
      if (r.status !== "approved" && r.status !== "pending") continue;
      const from = String(r.from_date || "").slice(0, 10);
      const to = String(r.to_date || "").slice(0, 10);
      if (to < monthStart || from > monthEnd) continue;
      const key = r.user_name || `User #${r.user_id || r.id}`;
      const list = byName.get(key) || [];
      list.push(r);
      byName.set(key, list);
    }
    return Array.from(byName.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [monthEnd, monthStart, requests]);

  return (
    <section className={UI.card + " p-4 sm:p-5"}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[var(--ats-text)]">Team leave grid</h3>
          <p className="mt-0.5 text-xs text-[var(--ats-text-muted)]">
            Month-at-a-glance approved and pending absences across your visible team.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="inline-flex items-center gap-1">
            <span className="h-3 w-3 rounded bg-emerald-500" /> Approved
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-3 w-3 rounded bg-amber-400" /> Pending
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-3 w-3 rounded bg-indigo-200" /> Holiday
          </span>
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className={UI.input + " h-8 w-40 text-xs"}
            aria-label="Team leave grid month"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[var(--ats-border)]">
        <table className="w-full min-w-[900px] border-collapse text-xs">
          <thead className="bg-slate-50 dark:bg-slate-800/60">
            <tr>
              <th className="sticky left-0 z-10 border-b border-r border-[var(--ats-border)] bg-slate-50 px-3 py-2 text-left font-semibold dark:bg-slate-800">
                Employee
              </th>
              {days.map((d) => {
                const holiday = holidayMap.get(d.iso);
                return (
                  <th
                    key={d.iso}
                    title={holiday || d.iso}
                    className={[
                      "w-7 border-b border-[var(--ats-border)] px-0.5 py-2 text-center font-medium",
                      holiday
                        ? "bg-indigo-100 text-indigo-800"
                        : d.weekend
                          ? "bg-slate-100 text-slate-400"
                          : "text-slate-600",
                    ].join(" ")}
                  >
                    {d.day}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {employees.map(([name, rows]) => (
              <tr key={name} className="border-t border-[var(--ats-border)]">
                <td className="sticky left-0 z-10 border-r border-[var(--ats-border)] bg-white px-3 py-2 font-medium whitespace-nowrap dark:bg-slate-900">
                  {name}
                </td>
                {days.map((d) => {
                  const holiday = holidayMap.get(d.iso);
                  const hit = rows.find((r) => {
                    const from = String(r.from_date || "").slice(0, 10);
                    const to = String(r.to_date || "").slice(0, 10);
                    return d.iso >= from && d.iso <= to;
                  });
                  let cellClass = d.weekend ? "bg-slate-50" : "";
                  let label = "";
                  let title = d.iso;
                  if (holiday) {
                    cellClass = "bg-indigo-100/70";
                    title = `${d.iso} — ${holiday}`;
                  } else if (hit) {
                    const code = hit.leave_type === "sick" ? "S" : "C";
                    cellClass =
                      hit.status === "approved"
                        ? "bg-emerald-500 text-white font-semibold"
                        : "bg-amber-300 text-amber-950 font-semibold";
                    label = code;
                    title = `${name}: ${hit.leave_type.toUpperCase()} (${hit.status})`;
                  }
                  return (
                    <td
                      key={d.iso}
                      title={title}
                      className={["border-l border-slate-100 px-0.5 py-2 text-center", cellClass].join(" ")}
                    >
                      {label}
                    </td>
                  );
                })}
              </tr>
            ))}
            {employees.length === 0 ? (
              <tr>
                <td colSpan={days.length + 1} className="px-4 py-8 text-center text-sm text-[var(--ats-text-muted)]">
                  No approved or pending leave requests overlap {month}.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}
