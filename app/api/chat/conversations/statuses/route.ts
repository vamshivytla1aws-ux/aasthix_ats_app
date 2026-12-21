import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StatusKind = "presenting" | "in_call" | "in_meeting" | "busy" | "active_now" | "none";

export async function GET() {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const convs = await query(
      `
      SELECT c.id, c.type
      FROM conversations c
      JOIN conversation_members cm ON cm.conversation_id = c.id
      WHERE cm.user_id = $1
      `,
      [access.user_id],
    );
    const ids = convs.rows.map((r: any) => Number(r.id)).filter((id: number) => Number.isFinite(id));
    if (!ids.length) return NextResponse.json({ statuses: [] });
    const directIds = convs.rows
      .filter((r: any) => String(r.type || "").toLowerCase() !== "group")
      .map((r: any) => Number(r.id))
      .filter((id: number) => Number.isFinite(id));

    const nowWindow = await query(
      `
      SELECT
        conversation_id,
        mode,
        status,
        start_at,
        end_at
      FROM chat_call_rooms
      WHERE status IN ('scheduled', 'active')
        AND start_at <= NOW() + INTERVAL '15 minutes'
        AND end_at >= NOW() - INTERVAL '5 minutes'
      `,
      [],
    );

    const latestMsgs = await query(
      `
      SELECT conversation_id, MAX(created_at) AS last_at
      FROM messages
      WHERE conversation_id = ANY($1::bigint[])
      GROUP BY conversation_id
      `,
      [ids],
    );

    const peerBusyMap = new Map<number, boolean>();
    if (directIds.length > 0) {
      const peerPrefs = await query(
        `SELECT cm.conversation_id, p.manual_presence
         FROM conversation_members cm
         JOIN chat_user_preferences p ON p.user_id = cm.user_id
         WHERE cm.conversation_id = ANY($1::bigint[])
           AND cm.user_id <> $2`,
        [directIds, access.user_id],
      );
      for (const row of peerPrefs.rows as Array<{ conversation_id: number; manual_presence?: string }>) {
        if (String(row.manual_presence || "available") === "busy") {
          peerBusyMap.set(Number(row.conversation_id), true);
        }
      }
    }

    const msgMap = new Map<number, number>();
    for (const row of latestMsgs.rows as Array<{ conversation_id: number; last_at: string }>) {
      msgMap.set(Number(row.conversation_id), new Date(row.last_at).getTime());
    }

    const evMap = new Map<number, { presenting: boolean; inCall: boolean; inMeeting: boolean }>();
    for (const row of nowWindow.rows as Array<{ conversation_id: number | null; mode: string; status: string }>) {
      const cid = Number(row.conversation_id || 0);
      if (!cid || !ids.includes(cid)) continue;
      const slot = evMap.get(cid) || { presenting: false, inCall: false, inMeeting: false };
      if (row.status === "active") {
        if (String(row.mode || "").toLowerCase() === "screenshare") slot.presenting = true;
        else slot.inCall = true;
      } else {
        slot.inMeeting = true;
      }
      evMap.set(cid, slot);
    }

    const statuses = ids.map((conversationId: number) => {
      const ev = evMap.get(conversationId);
      let kind: StatusKind = "none";
      if (ev?.presenting) kind = "presenting";
      else if (ev?.inCall) kind = "in_call";
      else if (ev?.inMeeting) kind = "in_meeting";
      else if (peerBusyMap.get(conversationId)) kind = "busy";
      else {
        const lastAt = msgMap.get(conversationId) || 0;
        if (Date.now() - lastAt <= 5 * 60_000) kind = "active_now";
      }
      return {
        conversation_id: conversationId,
        status_kind: kind,
      };
    });

    return NextResponse.json({ statuses });
  } catch (error) {
    console.error("chat/conversations/statuses GET", error);
    return NextResponse.json({ error: "Failed to load conversation statuses." }, { status: 500 });
  }
}
