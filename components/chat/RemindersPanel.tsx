"use client";

import { useState, type FormEvent } from "react";
import { Bell, BellOff, Clock, Plus, Trash2, X } from "lucide-react";
import { apiFetchJson } from "@/lib/apiClient";

export type ReminderAlert = {
  delivery_id: number;
  reminder_id: number;
  stage: "morning" | "60m" | "30m" | "snooze";
  delivered_at: string;
  title: string;
  notes: string | null;
  due_at: string;
  conversation_id: number | null;
  post_to_chat: boolean;
  user_id: number;
};

export type ReminderItem = {
  id: number;
  user_id: number;
  conversation_id: number | null;
  title: string;
  notes: string | null;
  due_at: string;
  morning_hour: number;
  notify_morning: boolean;
  notify_60m: boolean;
  notify_30m: boolean;
  post_to_chat: boolean;
  status: string;
};

export type RemindersPayload = {
  activeAlerts: ReminderAlert[];
  upcoming: ReminderItem[];
  past: ReminderItem[];
};

export type ParsedReminderDraft = {
  title: string;
  dueAt: string;
  stages: { stage: string; at: string; label: string }[];
};

function fmtIst(iso: string) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso)) + " IST";
}

function stageText(stage: ReminderAlert["stage"]) {
  if (stage === "morning") return "Morning reminder";
  if (stage === "60m") return "1 hour left";
  if (stage === "30m") return "30 min left";
  return "Snoozed";
}

export function ReminderAlertBanner({
  alerts,
  currentUserId,
  onMutate,
}: {
  alerts: ReminderAlert[];
  currentUserId: number;
  onMutate: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  if (!alerts.length) return null;

  async function act(reminderId: number | string, body: object, key: string) {
    setBusyId(key);
    setErrorMsg(null);
    try {
      await apiFetchJson(`/api/chat/reminders/${Number(reminderId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      onMutate();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Could not update reminder. Please retry.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="shrink-0 max-h-[34vh] space-y-1.5 overflow-y-auto border-b border-amber-500/30 bg-amber-500/10 px-3 py-2" role="alert" aria-live="polite">
      {errorMsg ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[11px] text-red-200">{errorMsg}</div>
      ) : null}
      {alerts.slice(0, 3).map((alert) => {
        const reminderId = Number(alert.reminder_id);
        const deliveryId = Number(alert.delivery_id);
        const isOwner = Number(alert.user_id) === Number(currentUserId);
        return (
          <div key={deliveryId} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-[var(--chat-text)]">
            <Bell className="h-4 w-4 shrink-0 text-amber-400" aria-hidden />
            <div className="min-w-0 flex-1 basis-[180px] leading-snug">
              <span className="font-semibold text-amber-300">{stageText(alert.stage)}</span>
              {" · "}
              <span className="font-medium">{alert.title}</span>
              {" · "}
              <span className="text-[var(--chat-muted)]">{fmtIst(alert.due_at)}</span>
              {alert.notes ? <span className="ml-1 text-[var(--chat-muted)]">({alert.notes})</span> : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void act(reminderId, { action: "snooze", deliveryId, minutes: 10 }, `s-${deliveryId}`)}
                className="min-h-[30px] rounded-lg border border-[var(--chat-border)] px-2 py-1 text-[11px] hover:border-[var(--chat-primary)] disabled:opacity-50"
              >
                {busyId === `s-${deliveryId}` ? "…" : "Snooze 10m"}
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void act(reminderId, { action: "dismiss_alert", deliveryId }, `d-${deliveryId}`)}
                className="min-h-[30px] rounded-lg bg-[var(--chat-primary)] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
              >
                {busyId === `d-${deliveryId}` ? "…" : "Dismiss"}
              </button>
              {isOwner ? (
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void act(reminderId, { action: "dismiss_all" }, `a-${deliveryId}`)}
                  className="min-h-[30px] rounded-lg border border-[var(--chat-border)] px-2 py-1 text-[11px] text-[var(--chat-muted)] hover:text-[var(--chat-text)] disabled:opacity-50"
                  title="Stop all remaining reminders for this meeting"
                >
                  {busyId === `a-${deliveryId}` ? "…" : "Dismiss all"}
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
      {alerts.length > 3 ? (
        <div className="text-[11px] font-medium text-[var(--chat-muted)]">
          +{alerts.length - 3} more active alert{alerts.length - 3 === 1 ? "" : "s"} — open Reminders to view all.
        </div>
      ) : null}
    </div>
  );
}

export default function RemindersPanel({
  data,
  currentUserId,
  activeConversationId,
  activeConversationName,
  initialDraft,
  onClearDraft,
  onClose,
  onMutate,
}: {
  data?: RemindersPayload;
  currentUserId: number;
  activeConversationId?: number | null;
  activeConversationName?: string | null;
  initialDraft?: ParsedReminderDraft | null;
  onClearDraft?: () => void;
  onClose: () => void;
  onMutate: () => void;
}) {
  const istDate = (iso?: string) => {
    const d = iso ? new Date(iso) : new Date(Date.now() + 2 * 3600_000);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
  };
  const istTime = (iso?: string) => {
    const d = iso ? new Date(iso) : new Date(Date.now() + 2 * 3600_000);
    return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  };

  const [title, setTitle] = useState(initialDraft?.title ?? "");
  const [date, setDate] = useState(istDate(initialDraft?.dueAt));
  const [time, setTime] = useState(istTime(initialDraft?.dueAt));
  const [notes, setNotes] = useState("");
  const [notifyMorning, setNotifyMorning] = useState(true);
  const [notify60m, setNotify60m] = useState(true);
  const [notify30m, setNotify30m] = useState(true);
  const [postToChat, setPostToChat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(""); setErr("");
    try {
      const dueAt = new Date(`${date}T${time}:00+05:30`).toISOString();
      await apiFetchJson("/api/chat/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          notes: notes.trim() || null,
          dueAt,
          conversationId: activeConversationId ?? null,
          postToChat: Boolean(postToChat && activeConversationId),
          morningHour: 9,
          notifyMorning,
          notify60m,
          notify30m,
        }),
      });
      setTitle(""); setNotes(""); setPostToChat(false);
      setMsg("Reminder saved.");
      onClearDraft?.();
      onMutate();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not save reminder.");
    } finally {
      setBusy(false);
    }
  }

  async function dismissAll(id: number) {
    setErr("");
    try {
      await apiFetchJson(`/api/chat/reminders/${Number(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss_all" }),
      });
      onMutate();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not dismiss reminder.");
    }
  }

  async function remove(id: number) {
    setErr("");
    try {
      await apiFetchJson(`/api/chat/reminders/${Number(id)}`, { method: "DELETE" });
      onMutate();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not delete reminder.");
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[var(--chat-surface)] text-[var(--chat-text)]">
      <header className="flex items-center gap-3 border-b border-[var(--chat-border)] px-4 py-3">
        <Bell className="h-5 w-5 text-[var(--chat-primary)]" aria-hidden />
        <div className="flex-1">
          <h2 className="font-semibold">Meeting Reminders</h2>
          <p className="text-xs text-[var(--chat-muted)]">Morning 9:00 AM · 1 hr before · 30 min before (IST)</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close reminders" className="rounded-lg p-1.5 hover:bg-white/5">
          <X className="h-5 w-5" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {data?.activeAlerts?.length ? (
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-300">Active Alerts ({data.activeAlerts.length})</h3>
            <ReminderAlertBanner alerts={data.activeAlerts} currentUserId={currentUserId} onMutate={onMutate} />
          </section>
        ) : null}

        <form onSubmit={save} className="space-y-3 rounded-xl border border-[var(--chat-border)] p-3.5 text-sm">
          <div className="flex items-center gap-2 font-semibold">
            <Plus className="h-4 w-4 text-[var(--chat-primary)]" aria-hidden />
            <span>{initialDraft ? "Confirm parsed reminder" : "Add client meeting reminder"}</span>
          </div>
          <label className="block space-y-1 text-xs">
            <span className="text-[var(--chat-muted)]">Meeting / reminder title</span>
            <input
              required
              minLength={2}
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Client meeting with Bellfast"
              className="w-full rounded-lg border border-[var(--chat-border)] bg-transparent px-3 py-2 text-sm"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--chat-muted)]">Date (IST)</span>
              <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="w-full rounded-lg border border-[var(--chat-border)] bg-transparent px-3 py-2 text-sm" />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--chat-muted)]">Time (IST)</span>
              <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} className="w-full rounded-lg border border-[var(--chat-border)] bg-transparent px-3 py-2 text-sm" />
            </label>
          </div>
          <label className="block space-y-1 text-xs">
            <span className="text-[var(--chat-muted)]">Notes (optional)</span>
            <input maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Agenda, Meet link, SPOC name…" className="w-full rounded-lg border border-[var(--chat-border)] bg-transparent px-3 py-2 text-sm" />
          </label>
          <div className="flex flex-wrap gap-3 text-xs">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={notifyMorning} onChange={(e) => setNotifyMorning(e.target.checked)} /> Morning (9:00 AM)</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={notify60m} onChange={(e) => setNotify60m(e.target.checked)} /> 1 hr before</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={notify30m} onChange={(e) => setNotify30m(e.target.checked)} /> 30 min before</label>
          </div>
          {activeConversationId ? (
            <label className="flex items-center gap-2 text-xs text-[var(--chat-muted)]">
              <input type="checkbox" checked={postToChat} onChange={(e) => setPostToChat(e.target.checked)} />
              <span>Also remind everyone in <strong className="text-[var(--chat-text)]">{activeConversationName || "this chat"}</strong></span>
            </label>
          ) : null}
          {initialDraft?.stages?.length ? (
            <div className="rounded-lg border border-[var(--chat-border)] px-3 py-2 text-xs text-[var(--chat-muted)]">
              Scheduled alerts: {initialDraft.stages.map((s) => s.label).join(" · ")}
            </div>
          ) : null}
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy || title.trim().length < 2} className="rounded-xl bg-[var(--chat-primary)] px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
              {busy ? "Saving…" : "Save reminder"}
            </button>
            {msg ? <span className="text-xs text-emerald-400" role="status">{msg}</span> : null}
            {err ? <span className="text-xs text-red-400" role="alert">{err}</span> : null}
          </div>
        </form>

        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--chat-muted)]">Upcoming ({data?.upcoming?.length ?? 0})</h3>
          {data?.upcoming?.length ? data.upcoming.map((item) => (
            <div key={item.id} className="flex items-start justify-between gap-2 rounded-xl border border-[var(--chat-border)] p-3 text-xs">
              <div className="min-w-0 space-y-1">
                <p className="font-semibold text-[var(--chat-text)]">{item.title}</p>
                <p className="flex items-center gap-1 text-[var(--chat-muted)]"><Clock className="h-3.5 w-3.5" aria-hidden /> {fmtIst(item.due_at)}</p>
                <p className="text-[var(--chat-muted)]">
                  {[item.notify_morning && "9 AM", item.notify_60m && "1 hr", item.notify_30m && "30 min"].filter(Boolean).join(" · ")}
                  {item.post_to_chat ? " · Shared in chat" : " · Only me"}
                </p>
                {item.notes ? <p className="text-[var(--chat-muted)]">{item.notes}</p> : null}
              </div>
              {Number(item.user_id) === Number(currentUserId) ? (
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" onClick={() => void dismissAll(item.id)} aria-label="Dismiss all alerts" title="Dismiss all alerts" className="rounded-lg p-1.5 text-[var(--chat-muted)] hover:text-[var(--chat-text)]"><BellOff className="h-4 w-4" /></button>
                  <button type="button" onClick={() => void remove(item.id)} aria-label="Delete reminder" title="Delete reminder" className="rounded-lg p-1.5 text-[var(--chat-muted)] hover:text-red-400"><Trash2 className="h-4 w-4" /></button>
                </div>
              ) : null}
            </div>
          )) : <p className="text-xs text-[var(--chat-muted)]">No upcoming reminders yet. Type <code>/remind Client meeting 24 Dec 3:30 PM</code> in any chat or add one above.</p>}
        </section>

        {data?.past?.length ? (
          <details className="rounded-xl border border-[var(--chat-border)] p-3 text-xs">
            <summary className="cursor-pointer font-medium text-[var(--chat-muted)]">Past / dismissed ({data.past.length})</summary>
            <div className="mt-2 space-y-1.5">
              {data.past.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-2 text-[var(--chat-muted)]">
                  <span>{item.title} · {fmtIst(item.due_at)}</span>
                  <span className="capitalize">{item.status}</span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </div>
  );
}
