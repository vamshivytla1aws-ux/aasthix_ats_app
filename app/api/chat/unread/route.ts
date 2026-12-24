import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const res = await query(
      `SELECT COALESCE(COUNT(m.id), 0)::int AS total_unread
       FROM conversation_members cm
       JOIN messages m
         ON m.conversation_id = cm.conversation_id
        AND m.created_at > cm.last_read_at
        AND m.sender_id <> $1
        AND m.parent_message_id IS NULL
        AND m.deleted_at IS NULL
       WHERE cm.user_id = $1`,
      [access.user_id]
    );

    const total = Number((res.rows[0] as { total_unread?: number } | undefined)?.total_unread || 0);
    return NextResponse.json(
      { total_unread: total },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("chat/unread GET", error);
    return NextResponse.json({ error: "Failed to load unread count" }, { status: 500 });
  }
}
