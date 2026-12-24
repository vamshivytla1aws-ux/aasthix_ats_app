import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { publishChatEvent } from "@/lib/chat/realtimeBus";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noCache = { "Cache-Control": "private, no-store" };

const patchSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("dismiss_alert"), deliveryId: z.coerce.number().int().positive().safe() }),
  z.object({ action: z.literal("dismiss_all") }),
  z.object({
    action: z.literal("snooze"),
    deliveryId: z.coerce.number().int().positive().safe(),
    minutes: z.coerce.number().int().min(1).max(120).default(10),
  }),
  z.object({
    action: z.literal("update"),
    title: z.string().trim().min(2).max(160).optional(),
    notes: z.string().trim().max(500).optional().nullable(),
    dueAt: z.string().datetime({ offset: true }).optional(),
    morningHour: z.coerce.number().int().min(0).max(23).optional(),
    notifyMorning: z.boolean().optional(),
    notify60m: z.boolean().optional(),
    notify30m: z.boolean().optional(),
  }),
]);

async function notifyReminderRecipients(
  reminder: { id: number; user_id: number; conversation_id: number | null; post_to_chat: boolean },
  payload: Record<string, unknown>
) {
  const recipients = new Set<number>([Number(reminder.user_id)]);
  if (reminder.post_to_chat && reminder.conversation_id) {
    const mem = await query("SELECT user_id FROM conversation_members WHERE conversation_id = $1", [
      Number(reminder.conversation_id),
    ]);
    for (const r of mem.rows) recipients.add(Number(r.user_id));
  }
  for (const recipientId of recipients) {
    publishChatEvent("reminder.updated", Number(reminder.conversation_id ?? 0), {
      ...payload,
      reminder_id: Number(reminder.id),
      recipient_user_id: recipientId,
    });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: noCache });
    const reminderId = parsePositiveInt(params.id);
    if (!reminderId) {
      return NextResponse.json({ error: "Invalid reminder id" }, { status: 400, headers: noCache });
    }

    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid update payload" }, { status: 400, headers: noCache });
    }
    const body = parsed.data;

    const remRes = await query("SELECT * FROM chat_reminders WHERE id = $1", [reminderId]);
    const reminder = remRes.rows[0] as
      | { id: number; user_id: number; conversation_id: number | null; post_to_chat: boolean; due_at: string; status: string }
      | undefined;
    if (!reminder) return NextResponse.json({ error: "Reminder not found" }, { status: 404, headers: noCache });

    const isCreator = Number(reminder.user_id) === Number(gate.access.user_id);
    const isSharedMember =
      !isCreator &&
      reminder.post_to_chat &&
      reminder.conversation_id &&
      Boolean(
        (
          await query("SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2", [
            Number(reminder.conversation_id),
            gate.access.user_id,
          ])
        ).rowCount
      );

    if (body.action === "dismiss_alert") {
      if (!isCreator && !isSharedMember) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noCache });
      const upd = await query(
        `UPDATE chat_reminder_deliveries SET dismissed_at = NOW(), snooze_until = NULL
         WHERE id = $1 AND reminder_id = $2 AND recipient_user_id = $3
         RETURNING id`,
        [body.deliveryId, reminderId, gate.access.user_id]
      );
      if (!upd.rowCount) return NextResponse.json({ error: "Alert not found" }, { status: 404, headers: noCache });
      publishChatEvent("reminder.updated", Number(reminder.conversation_id ?? 0), {
        reminder_id: reminderId,
        delivery_id: body.deliveryId,
        recipient_user_id: gate.access.user_id,
        action: "dismiss_alert",
      });
      return NextResponse.json({ ok: true }, { headers: noCache });
    }

    if (body.action === "snooze") {
      if (!isCreator && !isSharedMember) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noCache });
      if (reminder.status !== "active") {
        return NextResponse.json({ error: "Only active reminders can be snoozed." }, { status: 400, headers: noCache });
      }
      const snoozeUntil = new Date(Date.now() + body.minutes * 60_000).toISOString();
      const upd = await query(
        `UPDATE chat_reminder_deliveries SET snooze_until = $4, dismissed_at = NULL
         WHERE id = $1 AND reminder_id = $2 AND recipient_user_id = $3
         RETURNING id`,
        [body.deliveryId, reminderId, gate.access.user_id, snoozeUntil]
      );
      if (!upd.rowCount) return NextResponse.json({ error: "Alert not found" }, { status: 404, headers: noCache });
      publishChatEvent("reminder.updated", Number(reminder.conversation_id ?? 0), {
        reminder_id: reminderId,
        delivery_id: body.deliveryId,
        recipient_user_id: gate.access.user_id,
        action: "snooze",
        snooze_until: snoozeUntil,
      });
      return NextResponse.json({ ok: true, snoozeUntil }, { headers: noCache });
    }

    if (body.action === "dismiss_all") {
      if (!isCreator) {
        return NextResponse.json({ error: "Only the creator can dismiss all alerts for this reminder." }, { status: 403, headers: noCache });
      }
      await query(
        "UPDATE chat_reminders SET status = 'dismissed', dismissed_at = NOW(), updated_at = NOW() WHERE id = $1",
        [reminderId]
      );
      await query(
        "UPDATE chat_reminder_deliveries SET dismissed_at = NOW(), snooze_until = NULL WHERE reminder_id = $1 AND dismissed_at IS NULL",
        [reminderId]
      );
      await notifyReminderRecipients(reminder, { action: "dismiss_all" });
      return NextResponse.json({ ok: true }, { headers: noCache });
    }

    // update
    if (!isCreator) {
      return NextResponse.json({ error: "Only the creator can edit this reminder." }, { status: 403, headers: noCache });
    }
    const nextDue = body.dueAt ?? reminder.due_at;
    const dueDate = new Date(nextDue);
    if (!Number.isFinite(dueDate.getTime()) || (body.dueAt && dueDate.getTime() < Date.now() - 60_000)) {
      return NextResponse.json({ error: "Choose a future meeting date and time." }, { status: 400, headers: noCache });
    }
    const dueChanged = Boolean(body.dueAt && dueDate.getTime() !== new Date(reminder.due_at).getTime());

    await query(
      `UPDATE chat_reminders
       SET title = COALESCE($2, title),
           notes = CASE WHEN $3::boolean THEN $4 ELSE notes END,
           due_at = $5,
           morning_hour = COALESCE($6, morning_hour),
           notify_morning = COALESCE($7, notify_morning),
           notify_60m = COALESCE($8, notify_60m),
           notify_30m = COALESCE($9, notify_30m),
           status = 'active',
           updated_at = NOW()
       WHERE id = $1`,
      [
        reminderId,
        body.title ?? null,
        body.notes !== undefined,
        body.notes ?? null,
        dueDate.toISOString(),
        body.morningHour ?? null,
        body.notifyMorning ?? null,
        body.notify60m ?? null,
        body.notify30m ?? null,
      ]
    );
    if (dueChanged) {
      await query("DELETE FROM chat_reminder_deliveries WHERE reminder_id = $1", [reminderId]);
    }
    await notifyReminderRecipients(reminder, { action: "updated" });
    return NextResponse.json({ ok: true }, { headers: noCache });
  } catch (error) {
    console.error("chat/reminders/[id] PATCH", error);
    return NextResponse.json({ error: "Failed to update reminder" }, { status: 500, headers: noCache });
  }
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: noCache });
    const reminderId = parsePositiveInt(params.id);
    if (!reminderId) {
      return NextResponse.json({ error: "Invalid reminder id" }, { status: 400, headers: noCache });
    }
    const del = await query(
      "DELETE FROM chat_reminders WHERE id = $1 AND user_id = $2 RETURNING id, user_id, conversation_id, post_to_chat",
      [reminderId, gate.access.user_id]
    );
    if (!del.rowCount) return NextResponse.json({ error: "Reminder not found" }, { status: 404, headers: noCache });
    await notifyReminderRecipients(
      del.rows[0] as { id: number; user_id: number; conversation_id: number | null; post_to_chat: boolean },
      { action: "deleted" }
    );
    return NextResponse.json({ ok: true }, { headers: noCache });
  } catch (error) {
    console.error("chat/reminders/[id] DELETE", error);
    return NextResponse.json({ error: "Failed to delete reminder" }, { status: 500, headers: noCache });
  }
}
