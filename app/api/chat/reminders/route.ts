import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import {
  computeReminderStages,
  formatIstDateTime,
  formatStageLabel,
  listUserReminders,
  parseNaturalReminder,
} from "@/lib/chat/reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noCache = { "Cache-Control": "private, no-store" };

const parseSchema = z.object({
  action: z.literal("parse"),
  text: z.string().trim().min(2).max(400),
});

const createSchema = z.object({
  action: z.literal("create").optional(),
  title: z.string().trim().min(2).max(160),
  notes: z.string().trim().max(500).optional().nullable(),
  dueAt: z.string().datetime({ offset: true }),
  conversationId: z.coerce.number().int().positive().safe().optional().nullable(),
  postToChat: z.boolean().optional().default(false),
  morningHour: z.coerce.number().int().min(0).max(23).optional().default(9),
  notifyMorning: z.boolean().optional().default(true),
  notify60m: z.boolean().optional().default(true),
  notify30m: z.boolean().optional().default(true),
});

export async function GET() {
  const gate = await requirePermission("chat.view");
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: noCache });
  try {
    const data = await listUserReminders(gate.access.user_id);
    return NextResponse.json(data, { headers: noCache });
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P01") {
      return NextResponse.json({ activeAlerts: [], upcoming: [], past: [] }, { headers: noCache });
    }
    console.error("chat/reminders GET", error);
    return NextResponse.json({ error: "Failed to load reminders" }, { status: 500, headers: noCache });
  }
}

export async function POST(request: Request) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: noCache });
    const raw = await request.json().catch(() => null);
    if (!raw || typeof raw !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400, headers: noCache });
    }

    if ((raw as { action?: string }).action === "parse") {
      const parsed = parseSchema.safeParse(raw);
      if (!parsed.success) {
        return NextResponse.json({ error: "Enter a meeting description with date and time." }, { status: 400, headers: noCache });
      }
      const result = parseNaturalReminder(parsed.data.text);
      return NextResponse.json(result, { status: result.ok ? 200 : 422, headers: noCache });
    }

    const parsed = createSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Check title, date, and time fields." }, { status: 400, headers: noCache });
    }
    const body = parsed.data;
    const dueDate = new Date(body.dueAt);
    if (!Number.isFinite(dueDate.getTime()) || dueDate.getTime() < Date.now() - 60_000) {
      return NextResponse.json({ error: "Choose a future meeting date and time." }, { status: 400, headers: noCache });
    }

    if (body.conversationId) {
      const member = await query(
        "SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2",
        [body.conversationId, gate.access.user_id]
      );
      if (!member.rowCount) {
        return NextResponse.json({ error: "Not a member of that conversation." }, { status: 403, headers: noCache });
      }
    }

    const inserted = await query(
      `INSERT INTO chat_reminders
       (user_id, conversation_id, title, notes, due_at, morning_hour, notify_morning, notify_60m, notify_30m, post_to_chat)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        gate.access.user_id,
        body.conversationId ?? null,
        body.title,
        body.notes ?? null,
        dueDate.toISOString(),
        body.morningHour,
        body.notifyMorning,
        body.notify60m,
        body.notify30m,
        Boolean(body.postToChat && body.conversationId),
      ]
    );
    const reminder = inserted.rows[0];
    const stages = computeReminderStages(reminder).map((s) => ({
      stage: s.stage,
      at: s.scheduledFor.toISOString(),
      label: `${formatStageLabel(s.stage)} · ${formatIstDateTime(s.scheduledFor)}`,
    }));

    return NextResponse.json({ reminder, stages }, { status: 201, headers: noCache });
  } catch (error) {
    console.error("chat/reminders POST", error);
    return NextResponse.json({ error: "Failed to save reminder" }, { status: 500, headers: noCache });
  }
}
