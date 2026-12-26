"use client";

import React from "react";
import { appConfirm } from "@/components/ui/ConfirmProvider";
import Link from "next/link";
import useSWR from "swr";
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  LayoutGrid,
  List,
  RefreshCw,
  Save,
  Trash2,
  UserPlus,
} from "lucide-react";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import RowActionsMenu from "@/components/enterprise/RowActionsMenu";
import StatusBadge from "@/components/enterprise/StatusBadge";
import Toast from "@/components/Toast";
import { apiFetchJson } from "@/lib/apiClient";
import { sanitizeHttpUrl } from "@/lib/security";
import { dashboardFetcher } from "@/lib/swrFetcher";
import { UI } from "@/lib/ui";
import { toneFromStatus, toToastTone, toastMsForTone } from "@/lib/operationFeedback";
import { ATS_TIMEZONE_LABEL, atsIsoDate, formatInAtsTimezone, kolkataLocalToUtcIso } from "@/lib/timezones";
import { DatePicker, TimePicker } from "@/components/ui/DateTimeFields";

type TeamCalendarRecurrence = "none" | "daily" | "weekly" | "monthly";
type TeamCalendarStatus = "scheduled" | "updated" | "cancelled" | "sync_failed";
type CalendarScope = "upcoming" | "past" | "cancelled";
type ViewMode = "list" | "month";

type TeamCalendarEvent = {
  id: number;
  title: string;
  description: string | null;
  start_at: string;
  end_at: string;
  timezone: string;
  recurrence: TeamCalendarRecurrence;
  recurrence_until: string | null;
  attendee_emails: string[];
  meet_link: string | null;
  status: TeamCalendarStatus;
  calendar_sync_error: string | null;
  created_by_name?: string | null;
  can_edit?: boolean;
};

type CalendarStatus = {
  configured: boolean;
  connected: boolean;
  account_email: string | null;
};

type EventsResponse = {
  events: TeamCalendarEvent[];
  capabilities?: { can_manage?: boolean };
  calendar_status?: CalendarStatus;
};

type AttendeeOption = {
  id: number;
  full_name: string;
  email: string;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function splitEmails(value: string) {
  return Array.from(
    new Set(
      String(value || "")
        .split(/[,;\n]+/)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

function toDateInput(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value || "").slice(0, 10);
  const local = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return local.toISOString().slice(0, 10);
}

function toTimeInput(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "10:00";
  const local = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
}

function normalizeDateOnly(value: string | null | undefined) {
  if (!value) return "";
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value).trim());
  return match ? match[1] : "";
}

function monthBounds(year: number, monthIdx: number) {
  const from = `${year}-${String(monthIdx + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
  const to = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  const firstWeekday = new Date(Date.UTC(year, monthIdx, 1)).getUTCDay();
  const label = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, monthIdx, 1))
  );
  return { from, to, lastDay, firstWeekday, label };
}

function escapeIcsText(value: string) {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function toIcsUtc(iso: string) {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function downloadEventIcs(event: TeamCalendarEvent) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AASTHIX//Team Calendar//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:team-calendar-${event.id}@aasthix.local`,
    `DTSTAMP:${toIcsUtc(new Date().toISOString())}`,
    `DTSTART:${toIcsUtc(event.start_at)}`,
    `DTEND:${toIcsUtc(event.end_at)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
  ];
  const descParts = [event.description || ""];
  const safeMeet = sanitizeHttpUrl(event.meet_link);
  if (safeMeet) descParts.push(`Meet link: ${safeMeet}`);
  if (descParts.filter(Boolean).length) {
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.filter(Boolean).join("\n"))}`);
  }
  if (safeMeet) lines.push(`URL:${safeMeet}`);
  if (event.recurrence !== "none") {
    const until = normalizeDateOnly(event.recurrence_until);
    lines.push(
      `RRULE:FREQ=${event.recurrence.toUpperCase()}${until ? `;UNTIL=${until.replace(/-/g, "")}T182959Z` : ""}`
    );
  }
  for (const email of event.attendee_emails || []) {
    if (EMAIL_RE.test(email)) lines.push(`ATTENDEE:mailto:${email}`);
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${event.title.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 60) || "meeting"}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function TeamCalendarPage() {
  const [queryInput, setQueryInput] = React.useState("");
  const [debouncedQuery, setDebouncedQuery] = React.useState("");
  const [scope, setScope] = React.useState<CalendarScope>("upcoming");
  const [viewMode, setViewMode] = React.useState<ViewMode>("list");
  const todayIso = React.useMemo(() => atsIsoDate(), []);
  const [monthCursor, setMonthCursor] = React.useState(() => {
    const [y, m] = atsIsoDate().split("-").map(Number);
    return { year: y, monthIdx: m - 1 };
  });

  const [result, setResult] = React.useState<{
    tone: "success" | "partial" | "blocked" | "error" | "info";
    message: string;
    hint?: string;
  } | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [editingEventId, setEditingEventId] = React.useState<number | null>(null);

  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [meetingDate, setMeetingDate] = React.useState(() => atsIsoDate());
  const [meetingTime, setMeetingTime] = React.useState("10:00");
  const [durationMinutes, setDurationMinutes] = React.useState(30);
  const [attendees, setAttendees] = React.useState("");
  const [recurrence, setRecurrence] = React.useState<TeamCalendarRecurrence>("none");
  const [recurrenceUntil, setRecurrenceUntil] = React.useState("");

  React.useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(queryInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [queryInput]);

  const activeMonth = React.useMemo(
    () => monthBounds(monthCursor.year, monthCursor.monthIdx),
    [monthCursor]
  );

  const swrKey = React.useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (viewMode === "month") {
      params.set("scope", "all");
      params.set("from", activeMonth.from);
      params.set("to", activeMonth.to);
    } else {
      params.set("scope", scope);
    }
    return `/api/team-calendar/events?${params.toString()}`;
  }, [debouncedQuery, viewMode, scope, activeMonth]);

  const eventsSwr = useSWR<EventsResponse>(swrKey, dashboardFetcher, {
    refreshInterval: 60_000,
    revalidateOnFocus: false,
  });

  const canManage = eventsSwr.data?.capabilities?.can_manage === true;
  const calendarStatus = eventsSwr.data?.calendar_status;
  const calendarDisconnected = Boolean(calendarStatus && !calendarStatus.connected);
  const events = React.useMemo(() => eventsSwr.data?.events || [], [eventsSwr.data?.events]);

  const attendeesSwr = useSWR<{ attendees: AttendeeOption[] }>(
    canManage ? "/api/team-calendar/attendees" : null,
    dashboardFetcher,
    { revalidateOnFocus: false }
  );

  const parsedEmails = splitEmails(attendees);
  const invalidEmails = parsedEmails.filter((email) => !EMAIL_RE.test(email));

  const eventsByDay = React.useMemo(() => {
    const map = new Map<string, TeamCalendarEvent[]>();
    for (const ev of events) {
      const dayKey = toDateInput(ev.start_at);
      const list = map.get(dayKey) || [];
      list.push(ev);
      map.set(dayKey, list);
    }
    return map;
  }, [events]);

  function resetForm() {
    setEditingEventId(null);
    setTitle("");
    setDescription("");
    setMeetingDate(atsIsoDate());
    setMeetingTime("10:00");
    setDurationMinutes(30);
    setAttendees("");
    setRecurrence("none");
    setRecurrenceUntil("");
  }

  function handleMeetingDateChange(nextDate: string) {
    setMeetingDate(nextDate);
    if (recurrenceUntil && nextDate && recurrenceUntil < nextDate) {
      setRecurrenceUntil(nextDate);
    }
  }

  function addTeammateEmail(email: string) {
    const current = splitEmails(attendees);
    if (current.includes(email.toLowerCase())) return;
    setAttendees([...current, email.toLowerCase()].join(", "));
  }

  function fillForEdit(event: TeamCalendarEvent) {
    setEditingEventId(event.id);
    setTitle(event.title);
    setDescription(event.description || "");
    setMeetingDate(toDateInput(event.start_at));
    setMeetingTime(toTimeInput(event.start_at));
    const minutes = Math.round((new Date(event.end_at).getTime() - new Date(event.start_at).getTime()) / (60 * 1000));
    setDurationMinutes(Number.isFinite(minutes) && minutes >= 15 ? minutes : 30);
    setAttendees((event.attendee_emails || []).join(", "));
    setRecurrence(event.recurrence || "none");
    setRecurrenceUntil(normalizeDateOnly(event.recurrence_until));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function saveEvent() {
    if (!title.trim()) {
      setResult({ tone: "blocked", message: "Please enter a meeting title." });
      return;
    }
    if (parsedEmails.length === 0) {
      setResult({ tone: "blocked", message: "Add at least one attendee email." });
      return;
    }
    if (invalidEmails.length > 0) {
      setResult({
        tone: "blocked",
        message: `Invalid email address: ${invalidEmails[0]}`,
        hint: "Separate multiple email addresses with commas.",
      });
      return;
    }
    const startIso = kolkataLocalToUtcIso(meetingDate, meetingTime);
    if (!startIso) {
      setResult({ tone: "blocked", message: "Please enter a valid date and time.", hint: "Set date/time in IST and retry." });
      return;
    }
    if (recurrence !== "none") {
      if (!recurrenceUntil) {
        setResult({ tone: "blocked", message: "Select a repeat-until date for recurring meetings." });
        return;
      }
      if (recurrenceUntil < meetingDate) {
        setResult({ tone: "blocked", message: "Repeat-until date cannot be earlier than the meeting date." });
        return;
      }
    }
    const endIso = new Date(new Date(startIso).getTime() + Math.max(15, Number(durationMinutes || 30)) * 60 * 1000).toISOString();
    const payload = {
      title: title.trim(),
      description: description.trim() || null,
      start_at: startIso,
      end_at: endIso,
      recurrence,
      recurrence_until: recurrence === "none" ? null : recurrenceUntil || null,
      attendee_emails: parsedEmails,
    };

    setBusy("save");
    try {
      const response = await apiFetchJson<{
        operation_status?: "success" | "partial" | "blocked" | "error";
        user_message?: string;
        hint?: string;
      }>(editingEventId ? `/api/team-calendar/events/${editingEventId}` : "/api/team-calendar/events", {
        method: editingEventId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setResult({
        tone: toneFromStatus(response?.operation_status),
        message:
          response?.user_message ||
          (editingEventId ? "Team meeting updated and calendar invite re-synced." : "Team meeting scheduled with Google Calendar invite."),
        hint: response?.hint,
      });
      await eventsSwr.mutate();
      resetForm();
    } catch (error) {
      setResult({
        tone: "error",
        message: error instanceof Error ? error.message : "Failed to save meeting.",
        hint: "Check Google Calendar connection/scopes and try again.",
      });
    } finally {
      setBusy(null);
    }
  }

  async function cancelMeeting(event: TeamCalendarEvent) {
    if (!(await appConfirm(`Cancel "${event.title}" and send cancellation to attendees?`))) return;
    setBusy(`cancel-${event.id}`);
    try {
      const response = await apiFetchJson<{
        operation_status?: "success" | "partial" | "blocked" | "error";
        user_message?: string;
        hint?: string;
      }>(`/api/team-calendar/events/${event.id}`, { method: "DELETE" });
      setResult({
        tone: toneFromStatus(response?.operation_status),
        message: response?.user_message || "Meeting cancelled and attendees notified.",
        hint: response?.hint,
      });
      await eventsSwr.mutate();
      if (editingEventId === event.id) resetForm();
    } catch (error) {
      setResult({ tone: "error", message: error instanceof Error ? error.message : "Failed to cancel meeting." });
    } finally {
      setBusy(null);
    }
  }

  function shiftMonth(delta: number) {
    setMonthCursor((prev) => {
      const d = new Date(Date.UTC(prev.year, prev.monthIdx + delta, 1));
      return { year: d.getUTCFullYear(), monthIdx: d.getUTCMonth() };
    });
  }

  function goToday() {
    const [y, m] = atsIsoDate().split("-").map(Number);
    setMonthCursor({ year: y, monthIdx: m - 1 });
  }

  return (
    <AccessGate permissionKey="team_calendar.view">
      {result ? (
        <Toast
          message={result.message}
          detail={result.hint}
          variant={toToastTone(result.tone)}
          autoHideMs={toastMsForTone(result.tone)}
          onClose={() => setResult(null)}
        />
      ) : null}
      <ModulePageFrame
        title="Team Calendar"
        subtitle="Schedule internal one-time or recurring meetings with Google Meet and attendee invites."
        metrics={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={`Timezone ${ATS_TIMEZONE_LABEL}`} />
            {calendarStatus?.connected ? (
              <StatusBadge status={`Google Connected${calendarStatus.account_email ? ` · ${calendarStatus.account_email}` : ""}`} />
            ) : null}
          </div>
        }
        actions={
          <button
            type="button"
            className={UI.secondaryButton + " py-2 text-sm"}
            onClick={() => void eventsSwr.mutate()}
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
        }
      >
        {calendarDisconnected ? (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <strong>Google Calendar is not connected.</strong>{" "}
                {calendarStatus?.configured
                  ? "Connect the shared Google account in Settings before scheduling or editing team meetings."
                  : "Google Calendar OAuth is not configured on this environment yet."}
              </div>
            </div>
            <Link
              href="/settings"
              className="rounded-xl bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d5f59]"
            >
              Open Settings
            </Link>
          </div>
        ) : null}

        {canManage ? (
          <section className={UI.card + " p-4 sm:p-5"}>
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-[var(--ats-text)]">
                {editingEventId ? "Edit meeting" : "Create meeting"}
              </h2>
              {editingEventId ? (
                <button type="button" className={UI.secondaryButton + " py-2 text-sm"} onClick={resetForm}>
                  Cancel edit
                </button>
              ) : null}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label htmlFor="tc-title" className={UI.label}>
                  Meeting title
                </label>
                <input
                  id="tc-title"
                  maxLength={200}
                  className={UI.input}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Engineering sync"
                />
              </div>
              <div>
                <label htmlFor="tc-attendees" className={UI.label}>
                  Attendee emails
                </label>
                <input
                  id="tc-attendees"
                  className={UI.input}
                  value={attendees}
                  onChange={(event) => setAttendees(event.target.value)}
                  placeholder="teammate1@aasthix.com, teammate2@aasthix.com"
                />
                {invalidEmails.length > 0 ? (
                  <p role="alert" className="mt-1 text-xs text-rose-600">
                    Invalid email: {invalidEmails[0]}
                  </p>
                ) : attendeesSwr.data?.attendees?.length ? (
                  <div className="mt-2 flex items-center gap-2">
                    <UserPlus className="h-3.5 w-3.5 shrink-0 text-[#0f766e]" />
                    <select
                      aria-label="Quick-add teammate"
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) addTeammateEmail(e.target.value);
                        e.target.value = "";
                      }}
                      className="rounded-lg border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] px-2 py-1 text-xs text-[var(--ats-text)]"
                    >
                      <option value="">Quick-add teammate…</option>
                      {attendeesSwr.data.attendees.map((member) => (
                        <option key={member.id} value={member.email}>
                          {member.full_name} ({member.email})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </div>
              <div>
                <span className={UI.label}>Date (IST)</span>
                <DatePicker value={meetingDate} onChange={handleMeetingDateChange} aria-label="Meeting date" />
              </div>
              <div>
                <span className={UI.label}>Time (IST)</span>
                <TimePicker value={meetingTime} onChange={setMeetingTime} />
              </div>
              <div>
                <label htmlFor="tc-duration" className={UI.label}>
                  Duration
                </label>
                <select
                  id="tc-duration"
                  className={UI.select}
                  value={String(durationMinutes)}
                  onChange={(event) => setDurationMinutes(Number(event.target.value) || 30)}
                >
                  <option value="15">15 minutes</option>
                  <option value="30">30 minutes</option>
                  <option value="45">45 minutes</option>
                  <option value="60">1 hour</option>
                  <option value="90">1 hour 30 minutes</option>
                  <option value="120">2 hours</option>
                </select>
              </div>
              <div>
                <label htmlFor="tc-recurrence" className={UI.label}>
                  Recurrence
                </label>
                <select
                  id="tc-recurrence"
                  className={UI.select}
                  value={recurrence}
                  onChange={(event) => setRecurrence(event.target.value as TeamCalendarRecurrence)}
                >
                  <option value="none">No repeat</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
              {recurrence !== "none" ? (
                <div>
                  <span className={UI.label}>Repeat until</span>
                  <DatePicker
                    value={recurrenceUntil}
                    onChange={setRecurrenceUntil}
                    min={meetingDate}
                    aria-label="Recurrence end date"
                  />
                </div>
              ) : null}
            </div>
            <div className="mt-3">
              <label htmlFor="tc-notes" className={UI.label}>
                Notes (optional)
              </label>
              <textarea
                id="tc-notes"
                maxLength={4000}
                className={UI.input + " min-h-[104px] py-3"}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Agenda or context for attendees"
                rows={3}
              />
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#0d5f59] disabled:opacity-50"
                onClick={() => void saveEvent()}
                disabled={busy === "save" || calendarDisconnected}
              >
                <Save className="h-4 w-4" />
                {busy === "save" ? "Saving..." : editingEventId ? "Update meeting" : "Create meeting"}
              </button>
              {parsedEmails.length > 0 && invalidEmails.length === 0 ? (
                <span className="text-xs text-[var(--ats-text-muted)]">
                  {parsedEmails.length} attendee{parsedEmails.length === 1 ? "" : "s"}
                </span>
              ) : null}
            </div>
          </section>
        ) : (
          <div role="status" className="mb-4 rounded-xl border border-[var(--ats-border)] bg-[var(--ats-bg-panel)] p-3 text-xs text-[var(--ats-text-muted)]">
            You have read-only access to Team Calendar. Ask an admin for scheduling permission to create or manage meetings.
          </div>
        )}

        <section className={UI.card + " mt-4 p-4 sm:p-5"}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {viewMode === "list" ? (
                <div className="inline-flex rounded-xl border border-[var(--ats-border)] p-1" role="tablist" aria-label="Meeting timeframe">
                  {(["upcoming", "past", "cancelled"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={scope === tab}
                      onClick={() => setScope(tab)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize transition ${
                        scope === tab
                          ? "bg-[#0f766e] text-white"
                          : "text-[var(--ats-text-muted)] hover:text-[var(--ats-text)]"
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Previous month"
                    onClick={() => shiftMonth(-1)}
                    className="rounded-lg border border-[var(--ats-border)] p-1.5 text-[var(--ats-text)] hover:bg-teal-50/40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="min-w-[140px] text-center text-sm font-semibold text-[var(--ats-text)]">
                    {activeMonth.label}
                  </span>
                  <button
                    type="button"
                    aria-label="Next month"
                    onClick={() => shiftMonth(1)}
                    className="rounded-lg border border-[var(--ats-border)] p-1.5 text-[var(--ats-text)] hover:bg-teal-50/40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={goToday}
                    className="rounded-lg border border-[var(--ats-border)] px-2.5 py-1 text-xs font-semibold text-[#0f766e]"
                  >
                    Today
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Search meetings by title or notes"
                className={UI.input + " w-56"}
                value={queryInput}
                onChange={(event) => setQueryInput(event.target.value)}
                placeholder="Search title or notes…"
              />
              <div className="inline-flex rounded-xl border border-[var(--ats-border)] p-1" role="group" aria-label="View mode">
                <button
                  type="button"
                  aria-pressed={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                    viewMode === "list" ? "bg-[#0d3b38] text-white" : "text-[var(--ats-text-muted)]"
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
                  List
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "month"}
                  onClick={() => setViewMode("month")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                    viewMode === "month" ? "bg-[#0d3b38] text-white" : "text-[var(--ats-text-muted)]"
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  Month
                </button>
              </div>
            </div>
          </div>

          {eventsSwr.error ? (
            <div role="alert" className="text-sm text-rose-700">
              Unable to load team meetings.{" "}
              <button type="button" className="underline" onClick={() => void eventsSwr.mutate()}>
                Retry
              </button>
            </div>
          ) : !eventsSwr.data ? (
            <div role="status" className="text-sm text-[var(--ats-text-muted)]">
              Loading meetings…
            </div>
          ) : viewMode === "month" ? (
            <div className="overflow-x-auto">
              <div className="grid min-w-[700px] grid-cols-7 gap-px rounded-xl border border-[var(--ats-border)] bg-[var(--ats-border)] overflow-hidden">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                  <div
                    key={d}
                    className="bg-[var(--ats-bg-panel)] px-2 py-2 text-center text-xs font-semibold uppercase tracking-wide text-[var(--ats-text-muted)]"
                  >
                    {d}
                  </div>
                ))}
                {Array.from({ length: activeMonth.firstWeekday }).map((_, i) => (
                  <div key={`pad-${i}`} className="min-h-[96px] bg-slate-50/40 dark:bg-slate-900/20" />
                ))}
                {Array.from({ length: activeMonth.lastDay }).map((_, idx) => {
                  const dayNum = idx + 1;
                  const iso = `${monthCursor.year}-${String(monthCursor.monthIdx + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
                  const dayEvents = eventsByDay.get(iso) || [];
                  const isToday = iso === todayIso;
                  return (
                    <div
                      key={iso}
                      className={`min-h-[96px] bg-[var(--ats-bg-panel)] p-1.5 ${
                        isToday ? "ring-2 ring-inset ring-[#0f766e]" : ""
                      }`}
                    >
                      <div className={`mb-1 text-xs font-semibold ${isToday ? "text-[#0f766e]" : "text-[var(--ats-text-muted)]"}`}>
                        {dayNum}
                      </div>
                      <div className="space-y-1">
                        {dayEvents.slice(0, 3).map((ev) => (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={() => {
                              if (ev.can_edit) fillForEdit(ev);
                              else setViewMode("list");
                            }}
                            className="block w-full truncate rounded bg-teal-50 px-1.5 py-0.5 text-left text-[11px] font-medium text-[#0d3b38] hover:bg-teal-100"
                            title={`${ev.title} (${formatInAtsTimezone(ev.start_at)})`}
                          >
                            {toTimeInput(ev.start_at)} {ev.title}
                          </button>
                        ))}
                        {dayEvents.length > 3 ? (
                          <div className="px-1 text-[10px] text-[var(--ats-text-muted)]">
                            +{dayEvents.length - 3} more
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : events.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--ats-border)] p-8 text-center text-sm text-[var(--ats-text-muted)]">
              No {scope} team meetings found{debouncedQuery ? ` matching "${debouncedQuery}"` : ""}.
            </div>
          ) : (
            <div className="space-y-3">
              {events.map((event) => {
                const safeMeet = sanitizeHttpUrl(event.meet_link);
                const isCancelled = event.status === "cancelled";
                const rowBusy = busy === `cancel-${event.id}`;
                return (
                  <div key={event.id} className={UI.sectionCard + " p-3"}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-[var(--ats-text)]">{event.title}</div>
                        <div className="mt-1 text-xs text-[var(--ats-text-muted)]">
                          <CalendarDays className="mr-1 inline h-3.5 w-3.5" />
                          {formatInAtsTimezone(event.start_at)} -{" "}
                          {formatInAtsTimezone(event.end_at, { hour: "2-digit", minute: "2-digit", hour12: true })}
                        </div>
                        <div className="mt-1 text-xs text-[var(--ats-text-muted)]">
                          {event.recurrence === "none"
                            ? "One-time meeting"
                            : `${event.recurrence.toUpperCase()} until ${normalizeDateOnly(event.recurrence_until) || "end date not set"}`}
                          {event.created_by_name ? ` · Organized by ${event.created_by_name}` : ""}
                        </div>
                        <div className="mt-1 text-xs text-[var(--ats-text-muted)]">
                          Attendees ({(event.attendee_emails || []).length}): {(event.attendee_emails || []).join(", ") || "—"}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-3">
                          {safeMeet && !isCancelled ? (
                            <>
                              <a
                                className="inline-block text-xs font-semibold text-[#0f766e] underline hover:text-[#0d5f59]"
                                href={safeMeet}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Join Meet link
                              </a>
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard
                                    .writeText(safeMeet)
                                    .then(() => setResult({ tone: "info", message: "Meet link copied." }));
                                }}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ats-text-muted)] hover:text-[#0f766e]"
                              >
                                <Copy className="h-3 w-3" />
                                Copy link
                              </button>
                            </>
                          ) : null}
                          {!isCancelled ? (
                            <button
                              type="button"
                              onClick={() => downloadEventIcs(event)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ats-text-muted)] hover:text-[#0f766e]"
                            >
                              <Download className="h-3 w-3" />
                              .ics
                            </button>
                          ) : null}
                        </div>
                        {event.calendar_sync_error ? (
                          <div className="mt-1 text-xs text-[var(--ats-danger)]">{event.calendar_sync_error}</div>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={event.status.replace("_", " ")} />
                        {event.can_edit && !isCancelled && !rowBusy ? (
                          <RowActionsMenu
                            items={[
                              {
                                type: "button",
                                label: "Edit",
                                onClick: () => fillForEdit(event),
                              },
                              {
                                type: "button",
                                label: "Cancel meeting",
                                onClick: () => void cancelMeeting(event),
                                danger: true,
                                icon: <Trash2 className="h-4 w-4" />,
                              },
                            ]}
                          />
                        ) : rowBusy ? (
                          <span className="text-xs text-[var(--ats-text-muted)]">Cancelling…</span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </ModulePageFrame>
    </AccessGate>
  );
}
