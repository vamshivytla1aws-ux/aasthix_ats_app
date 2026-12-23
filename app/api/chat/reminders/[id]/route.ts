import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { publishChatEvent } from "@/lib/chat/realtimeBus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noCache = { "Cache-Control": "private, no-store" };

const patchSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("dismiss_alert"), deliveryId: z.coerce.number().int().positive().safe() }),
  z.object({ action: z.literal("dismiss_all") }),
  z.object({ action: z.literal("snooze"), deliveryId: z.coerce.number().int().positive().safe(), minutes: z.coerce.number().int().min(1).max(120).default(10) }),
  z.object({
    action: z.literal("update"),
    title: z.string().trim().min(2).max(160).optional(),
    notes: z.string().trim().max(500).optional().nullable(),
    dueAt: z.string().datetime().optional(),
    morningHour: z.number().int().min(0).max(23).optional(),
    notifyMorning: z.boolean().optional(),
    notify60m: z.boolean().optional(),
    notify30m: z.boolean().optional(),
  }),
]);

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const gate = await requirePermission("chat.view");
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: noCache });
  const reminderId = Number(params.id);
  if (!Number.isSafeInteger(reminderId) || reminderId < 1) {
    return NextResponse.json({ error: "Invalid reminder id" }, { status: 400, headers: noCache });
  }

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid update payload" }, { status: 400, headers: noCache });
  const body = parsed.data;

  const remRes = await query("SELECT * FROM chat_reminders WHERE id = $1", [reminderId]);
  const reminder = remRes.rows[0];
  if (!reminder) return NextResponse.json({ error: "Reminder not found" }, { status: 404, headers: noCache });

  const isCreator = Number(reminder.user_id) === gate.access.user_id;
  const isSharedMember =
    !isCreator &&
    reminder.post_to_chat &&
    reminder.conversation_id &&
    Boolean((await query("SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2", [Number(reminder.conversation_id), gate.access.user_id])).rowCount);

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
    if (!isCreator) return NextResponse.json({ error: "Only the creator can dismiss all alerts for this reminder." }, { status: 403, headers: noCache });
    await query("UPDATE chat_reminders SET status = 'dismissed', dismissed_at = NOW(), updated_at = NOW() WHERE id = $1", [reminderId]);
    await query("UPDATE chat_reminder_deliveries SET dismissed_at = NOW(), snooze_until = NULL WHERE reminder_id = $1 AND dismissed_at IS NULL", [reminderId]);
    publishChatEvent("reminder.updated", Number(reminder.conversation_id ?? 0), {
      reminder_id: reminderId,
      recipient_user_id: gate.access.user_id,
      action: "dismiss_all",
    });
    return NextResponse.json({ ok: true }, { headers: noCache });
  }

  // update
  if (!isCreator) return NextResponse.json({ error: "Only the creator can edit this reminder." }, { status: 403, headers: noCache });
  const nextDue = body.dueAt ?? reminder.due_at;
  const dueChanged = Boolean(body.dueAt && new Date(body.dueAt).getTime() !== new Date(reminder.due_at).getTime());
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
      nextDue,
      body.morningHour ?? null,
      body.notifyMorning ?? null,
      body.notify60m ?? null,
      body.notify30m ?? null,
    ]
  );
  if (dueChanged) {
    // Clear old stage deliveries so the rescheduled meeting fires cleanly for morning/60m/30m again.
    await query("DELETE FROM chat_reminder_deliveries WHERE reminder_id = $1", [reminderId]);
  }
  return NextResponse.json({ ok: true }, { headers: noCache });
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const gate = await requirePermission("chat.view");
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: noCache });
  const reminderId = Number(params.id);
  if (!Number.isSafeInteger(reminderId) || reminderId < 1) {
    return NextResponse.json({ error: "Invalid reminder id" }, { status: 400, headers: noCache });
  }
  const del = await query("DELETE FROM chat_reminders WHERE id = $1 AND user_id = $2 RETURNING id, conversation_id", [reminderId, gate.access.user_id]);
  if (!del.rowCount) return NextResponse.json({ error: "Reminder not found" }, { status: 404, headers: noCache });
  publishChatEvent("reminder.updated", Number(del.rows[0].conversation_id ?? 0), {
    reminder_id: reminderId,
    recipient_user_id: gate.access.user_id,
    action: "deleted",
  });
  return NextResponse.json({ ok: true }, { headers: noCache });
}
