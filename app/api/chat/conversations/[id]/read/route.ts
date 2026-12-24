import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  _request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const convId = parsePositiveInt(params.id);
    if (!convId) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const upd = await query(
      `UPDATE conversation_members
       SET last_read_at = NOW()
       WHERE conversation_id = $1 AND user_id = $2
       RETURNING conversation_id`,
      [convId, access.user_id]
    );
    if (!upd.rowCount) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("chat/read PATCH", error);
    return NextResponse.json({ error: "Failed to mark as read" }, { status: 500 });
  }
}
