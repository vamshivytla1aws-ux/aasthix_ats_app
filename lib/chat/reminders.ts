import { query } from "../db";
import { publishChatEvent } from "./realtimeBus";
import { indiaTime, offsetDay } from "../recruitmentIntelligence/domain";
import { BOT_EMAIL } from "../recruitmentIntelligence/delivery";

export type ReminderStage = "morning" | "60m" | "30m" | "snooze";

export type ChatReminderRow = {
  id: number;
  user_id: number;
  conversation_id: number | null;
  title: string;
  notes: string | null;
  due_at: string;
  timezone: string;
  morning_hour: number;
  notify_morning: boolean;
  notify_60m: boolean;
  notify_30m: boolean;
  post_to_chat: boolean;
  status: "active" | "completed" | "dismissed" | "cancelled";
  dismissed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ReminderDeliveryRow = {
  id: number;
  reminder_id: number;
  recipient_user_id: number;
  stage: ReminderStage;
  scheduled_for: string;
  snooze_until: string | null;
  delivered_at: string;
  dismissed_at: string | null;
  message_id: number | null;
};

export type ComputedStage = { stage: "morning" | "60m" | "30m"; scheduledFor: Date; graceMs: number };

const pad2 = (n: number) => String(n).padStart(2, "0");

function isValidCalendarDay(isoDay: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function formatIstDateTime(isoOrDate: string | Date): string {
  const date = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date) + " IST"
  );
}

export function formatStageLabel(stage: ReminderStage): string {
  switch (stage) {
    case "morning":
      return "Morning reminder";
    case "60m":
      return "1 hour left";
    case "30m":
      return "30 min left";
    case "snooze":
      return "Snoozed reminder";
  }
}

export function computeReminderStages(
  reminder: Pick<ChatReminderRow, "due_at" | "morning_hour" | "notify_morning" | "notify_60m" | "notify_30m" | "created_at">,
  includePastSince?: Date
): ComputedStage[] {
  const due = new Date(reminder.due_at);
  if (!Number.isFinite(due.getTime())) return [];
  const created = includePastSince ?? new Date(reminder.created_at);
  const { day: dueDay } = indiaTime(due);
  const morningIso = `${dueDay}T${pad2(Math.max(0, Math.min(23, Number(reminder.morning_hour ?? 9))))}:00:00+05:30`;
  const morningDate = new Date(morningIso);
  const stages: ComputedStage[] = [];

  if (reminder.notify_morning && morningDate.getTime() < due.getTime() && morningDate.getTime() > created.getTime()) {
    stages.push({ stage: "morning", scheduledFor: morningDate, graceMs: 60 * 60_000 });
  }
  if (reminder.notify_60m) {
    const t60 = new Date(due.getTime() - 60 * 60_000);
    if (t60.getTime() > created.getTime()) {
      stages.push({ stage: "60m", scheduledFor: t60, graceMs: 20 * 60_000 });
    }
  }
  if (reminder.notify_30m) {
    const t30 = new Date(due.getTime() - 30 * 60_000);
    if (t30.getTime() > created.getTime()) {
      stages.push({ stage: "30m", scheduledFor: t30, graceMs: 15 * 60_000 });
    }
  }
  return stages.sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

export function parseNaturalReminder(rawInput: string, now = new Date()): {
  ok: true;
  title: string;
  dueAt: string;
  stages: { stage: string; at: string; label: string }[];
} | { ok: false; error: string } {
  const cleaned = rawInput
    .replace(/^\/remind(?:me)?\s+/i, "")
    .replace(/^remind\s+me\s+(?:about|for|of|that|to)?\s*/i, "")
    .replace(/^i\s+have\s+(?:a\s+)?/i, "")
    .trim();
  if (cleaned.length < 3) {
    return { ok: false, error: "Include a title, date, and time (e.g. Client meeting with Bellfast on 24 Dec at 3:30 PM)." };
  }

  const { day: todayIst } = indiaTime(now);
  const currentYear = Number(todayIst.slice(0, 4));
  let targetDay: string | null = null;
  let working = cleaned;

  if (/\btoday\b/i.test(working)) {
    targetDay = todayIst;
    working = working.replace(/\b(?:on\s+)?today\b/i, " ");
  } else if (/\btomorrow\b/i.test(working)) {
    targetDay = offsetDay(todayIst, 1);
    working = working.replace(/\b(?:on\s+)?tomorrow\b/i, " ");
  } else {
    const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(working);
    const dmy = /\b(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b/.exec(working);
    const dMon = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/i.exec(working);
    const monD = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i.exec(working);

    if (iso) {
      targetDay = iso[1];
      working = working.replace(iso[0], " ");
    } else if (dMon) {
      const m = MONTHS[dMon[2].toLowerCase()];
      const d = Number(dMon[1]);
      const y = dMon[3] ? Number(dMon[3]) : currentYear;
      let candidate = `${y}-${pad2(m)}-${pad2(d)}`;
      if (!dMon[3] && candidate < todayIst) candidate = `${y + 1}-${pad2(m)}-${pad2(d)}`;
      targetDay = candidate;
      working = working.replace(new RegExp(`(?:\\bon\\s+)?${dMon[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"), " ");
    } else if (monD) {
      const m = MONTHS[monD[1].toLowerCase()];
      const d = Number(monD[2]);
      const y = monD[3] ? Number(monD[3]) : currentYear;
      let candidate = `${y}-${pad2(m)}-${pad2(d)}`;
      if (!monD[3] && candidate < todayIst) candidate = `${y + 1}-${pad2(m)}-${pad2(d)}`;
      targetDay = candidate;
      working = working.replace(new RegExp(`(?:\\bon\\s+)?${monD[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"), " ");
    } else if (dmy) {
      const d = Number(dmy[1]);
      const m = Number(dmy[2]);
      const rawY = dmy[3] ? Number(dmy[3]) : currentYear;
      const y = rawY < 100 ? 2000 + rawY : rawY;
      targetDay = `${y}-${pad2(m)}-${pad2(d)}`;
      working = working.replace(new RegExp(`(?:\\bon\\s+)?${dmy[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"), " ");
    }
  }

  if (!targetDay || !isValidCalendarDay(targetDay)) {
    return { ok: false, error: "Could not find a valid calendar date. Try: Client meeting on 24 Dec at 3:30 PM" };
  }

  const timeMatch =
    /(?:\bat\s+)?\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b/i.exec(working) ??
    /(?:\bat\s+)?\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(working);

  if (!timeMatch) {
    return { ok: false, error: "Could not find both a date and time. Try: Client meeting on 24 Dec at 3:30 PM" };
  }

  let hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2] ?? "0");
  const meridiem = timeMatch[3]?.toLowerCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) {
      return { ok: false, error: "Enter a valid 12-hour time (e.g. 3:30 PM, not 15:30 PM)." };
    }
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  }
  if (hour > 23 || minute > 59) {
    return { ok: false, error: "Enter a valid time (e.g. 3:30 PM or 15:30)." };
  }

  working = working.replace(timeMatch[0], " ");
  const title =
    working
      .replace(/\b(?:on|at|in|for|by)\s*$/i, "")
      .replace(/^\s*(?:on|at|for)\s+/i, "")
      .replace(/\s+/g, " ")
      .replace(/^[,.\-:\s]+|[,.\-:\s]+$/g, "")
      .trim()
      .slice(0, 160) || "Client meeting";

  const dueDate = new Date(`${targetDay}T${pad2(hour)}:${pad2(minute)}:00+05:30`);
  if (!Number.isFinite(dueDate.getTime())) {
    return { ok: false, error: "Invalid date or time." };
  }

  const stages = computeReminderStages(
    {
      due_at: dueDate.toISOString(),
      morning_hour: 9,
      notify_morning: true,
      notify_60m: true,
      notify_30m: true,
      created_at: now.toISOString(),
    },
    now
  ).map((s) => ({
    stage: s.stage,
    at: s.scheduledFor.toISOString(),
    label: `${formatStageLabel(s.stage)} · ${formatIstDateTime(s.scheduledFor)}`,
  }));

  return { ok: true, title, dueAt: dueDate.toISOString(), stages };
}

export async function runDueChatReminders(now = new Date()): Promise<{ fired: number; snoozed: number; completed: number }> {
  let fired = 0;
  let snoozed = 0;
  let completed = 0;

  try {
    const done = await query(
      `UPDATE chat_reminders SET status = 'completed', updated_at = NOW()
       WHERE status = 'active' AND due_at < $1::timestamptz - INTERVAL '1 hour'`,
      [now]
    );
    completed = Number(done.rowCount ?? 0);

    const activeRes = await query(
      `SELECT * FROM chat_reminders
       WHERE status = 'active'
         AND due_at > $1::timestamptz
         AND due_at <= $1::timestamptz + INTERVAL '26 hours'
       ORDER BY due_at ASC`,
      [now]
    );
    const activeReminders = activeRes.rows as ChatReminderRow[];

    for (const reminder of activeReminders) {
      const stages = computeReminderStages(reminder);
      const dueStages = stages.filter(
        (s) => now.getTime() >= s.scheduledFor.getTime() && now.getTime() < s.scheduledFor.getTime() + s.graceMs
      );
      if (!dueStages.length) continue;

      let recipients: number[] = [Number(reminder.user_id)];
      if (reminder.post_to_chat && reminder.conversation_id) {
        const mem = await query("SELECT user_id FROM conversation_members WHERE conversation_id = $1", [
          Number(reminder.conversation_id),
        ]);
        const ids = mem.rows.map((r) => Number(r.user_id)).filter(Number.isFinite);
        if (ids.length) recipients = [...new Set(ids)];
      }

      for (const stage of dueStages) {
        // Atomically claim deliveries FIRST so concurrent worker ticks never post duplicate chat messages.
        const claimedDeliveries: Array<{ id: number; recipientId: number }> = [];
        for (const recipientId of recipients) {
          const claimed = await query(
            `INSERT INTO chat_reminder_deliveries(reminder_id, recipient_user_id, stage, scheduled_for, delivered_at)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (reminder_id, recipient_user_id, stage) DO NOTHING
             RETURNING id`,
            [reminder.id, recipientId, stage.stage, stage.scheduledFor.toISOString(), now.toISOString()]
          );
          if (claimed.rowCount) {
            claimedDeliveries.push({ id: Number(claimed.rows[0].id), recipientId });
          }
        }

        if (!claimedDeliveries.length) continue;

        let postedMessageId: number | null = null;
        if (reminder.post_to_chat && reminder.conversation_id) {
          const label = formatStageLabel(stage.stage);
          const text = `Aasthix AI · Reminder (${label})\n${reminder.title} · ${formatIstDateTime(reminder.due_at)}${reminder.notes ? `\n${reminder.notes}` : ""}`;
          const insMsg = await query(
            `INSERT INTO messages(conversation_id, sender_id, content, is_system)
             SELECT $1, id, $2, TRUE FROM users WHERE email = $3 AND is_active = FALSE AND password_hash IS NULL
             RETURNING id, conversation_id, sender_id, content, is_system, created_at`,
            [Number(reminder.conversation_id), text, BOT_EMAIL]
          );
          if (insMsg.rows[0]) {
            postedMessageId = Number(insMsg.rows[0].id);
            await query("UPDATE conversations SET updated_at = NOW() WHERE id = $1", [Number(reminder.conversation_id)]);
            await query(
              `UPDATE chat_reminder_deliveries SET message_id = $1 WHERE id = ANY($2::bigint[])`,
              [postedMessageId, claimedDeliveries.map((d) => d.id)]
            );
            publishChatEvent("message.created", Number(reminder.conversation_id), {
              ...insMsg.rows[0],
              sender_name: "Aasthix AI",
              sender_email: BOT_EMAIL,
            });
          }
        }

        for (const d of claimedDeliveries) {
          fired++;
          publishChatEvent("reminder.fired", Number(reminder.conversation_id ?? 0), {
            delivery_id: d.id,
            reminder_id: Number(reminder.id),
            recipient_user_id: d.recipientId,
            stage: stage.stage,
            stage_label: formatStageLabel(stage.stage),
            title: reminder.title,
            notes: reminder.notes,
            due_at: reminder.due_at,
          });
        }
      }
    }

    // Atomic claim for snoozed deliveries so concurrent ticks cannot double-fire.
    const claimedSnoozes = await query(
      `UPDATE chat_reminder_deliveries d
       SET snooze_until = NULL, dismissed_at = NULL, delivered_at = $1::timestamptz
       FROM chat_reminders r
       WHERE r.id = d.reminder_id
         AND r.status = 'active'
         AND d.snooze_until IS NOT NULL
         AND d.snooze_until <= $1::timestamptz
       RETURNING d.id, d.reminder_id, d.recipient_user_id, r.title, r.notes, r.due_at, r.conversation_id`,
      [now.toISOString()]
    );
    for (const s of claimedSnoozes.rows) {
      snoozed++;
      publishChatEvent("reminder.fired", Number(s.conversation_id ?? 0), {
        delivery_id: Number(s.id),
        reminder_id: Number(s.reminder_id),
        recipient_user_id: Number(s.recipient_user_id),
        stage: "snooze",
        stage_label: "Snoozed reminder",
        title: s.title,
        notes: s.notes,
        due_at: s.due_at,
      });
    }
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== "42P01" && code !== "42703") {
      console.error("[chat-reminders]", error instanceof Error ? error.message : "unknown");
    }
  }
  return { fired, snoozed, completed };
}

export async function listUserReminders(userId: number) {
  const [alertsRes, upcomingRes, pastRes] = await Promise.all([
    // Re-check conversation_members so removed members no longer see shared reminder alerts.
    query(
      `SELECT d.id AS delivery_id, d.reminder_id, d.stage, d.delivered_at, d.scheduled_for,
              r.title, r.notes, r.due_at, r.conversation_id, r.post_to_chat, r.user_id
       FROM chat_reminder_deliveries d
       JOIN chat_reminders r ON r.id = d.reminder_id
       WHERE d.recipient_user_id = $1
         AND d.dismissed_at IS NULL
         AND d.snooze_until IS NULL
         AND r.status = 'active'
         AND (
           r.user_id = $1
           OR (r.post_to_chat = TRUE AND r.conversation_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = r.conversation_id AND cm.user_id = $1
           ))
         )
       ORDER BY d.delivered_at DESC LIMIT 30`,
      [userId]
    ),
    query(
      `SELECT r.*
       FROM chat_reminders r
       WHERE r.status = 'active'
         AND (
           r.user_id = $1
           OR (r.post_to_chat = TRUE AND r.conversation_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = r.conversation_id AND cm.user_id = $1
           ))
         )
       ORDER BY r.due_at ASC LIMIT 50`,
      [userId]
    ),
    query(
      `SELECT r.*
       FROM chat_reminders r
       WHERE r.status IN ('completed', 'dismissed', 'cancelled')
         AND r.user_id = $1
       ORDER BY r.due_at DESC LIMIT 20`,
      [userId]
    ),
  ]);
  return {
    activeAlerts: alertsRes.rows,
    upcoming: upcomingRes.rows,
    past: pastRes.rows,
  };
}
