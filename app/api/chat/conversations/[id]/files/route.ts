import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const convId = parsePositiveInt(params.id);
    if (!convId) return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });

    const memberCheck = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [convId, gate.access.user_id],
    );
    if (!memberCheck.rowCount) {
      return NextResponse.json({ error: "Not a member" }, { status: 403 });
    }

    const res = await query(
      `SELECT
         m.id,
         m.attachment_type,
         m.attachment_url,
         m.attachment_name,
         m.attachment_size,
         m.created_at,
         m.sender_id,
         u.full_name AS sender_name
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = $1
         AND m.deleted_at IS NULL
         AND m.attachment_url IS NOT NULL
         AND m.attachment_url <> ''
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 100`,
      [convId],
    );

    return NextResponse.json(
      { files: res.rows },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("chat/conversations/[id]/files GET", error);
    return NextResponse.json({ error: "Failed to load shared files" }, { status: 500 });
  }
}
