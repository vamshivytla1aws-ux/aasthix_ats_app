import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";
import { publishChatEvent } from "@/lib/chat/realtimeBus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const { searchParams } = new URL(request.url);
    const search = (searchParams.get("search")?.trim() || "").slice(0, 120);
    const limitRaw = Number(searchParams.get("limit"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.max(20, Math.trunc(limitRaw))) : 100;
    const cursorRaw = searchParams.get("cursor");
    let cursorIso: string | null = null;
    if (cursorRaw) {
      const parsed = Date.parse(cursorRaw);
      if (Number.isNaN(parsed)) {
        return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
      }
      cursorIso = new Date(parsed).toISOString();
    }

    const res = await query(
      `WITH member_conversations AS (
         SELECT
           c.id,
           c.name,
           c.type,
           c.created_by,
           c.created_at,
           c.updated_at,
           cm.last_read_at,
           COALESCE(ccp.muted, FALSE) AS muted,
           COALESCE(ccp.mention_only, FALSE) AS mention_only
         FROM conversations c
         JOIN conversation_members cm
           ON cm.conversation_id = c.id
          AND cm.user_id = $1
         LEFT JOIN chat_conversation_preferences ccp
           ON ccp.conversation_id = c.id
          AND ccp.user_id = $1
       ),
       unread_counts AS (
         SELECT
           mc.id AS conversation_id,
           COUNT(m.id)::int AS unread_count
         FROM member_conversations mc
         LEFT JOIN messages m
           ON m.conversation_id = mc.id
          AND m.created_at > mc.last_read_at
          AND m.sender_id <> $1
          AND m.parent_message_id IS NULL
          AND m.deleted_at IS NULL
         GROUP BY mc.id
       ),
       pin_counts AS (
         SELECT
           cp.conversation_id,
           COUNT(*)::int AS pin_count
         FROM conversation_pins cp
         JOIN member_conversations mc ON mc.id = cp.conversation_id
         GROUP BY cp.conversation_id
       ),
       last_messages AS (
         SELECT DISTINCT ON (m.conversation_id)
           m.conversation_id,
           jsonb_build_object(
             'id', m.id,
             'content', CASE WHEN m.deleted_at IS NOT NULL THEN '[message deleted]' ELSE m.content END,
             'sender_id', m.sender_id,
             'is_system', m.is_system,
             'created_at', m.created_at,
             'sender_name', u.full_name
           ) AS last_message
         FROM messages m
         JOIN member_conversations mc ON mc.id = m.conversation_id
         JOIN users u ON u.id = m.sender_id
         WHERE m.parent_message_id IS NULL
         ORDER BY m.conversation_id, m.created_at DESC, m.id DESC
       ),
       member_lists AS (
         SELECT
           cm2.conversation_id,
           jsonb_agg(
             jsonb_build_object(
               'user_id', mu.id,
               'full_name', mu.full_name,
               'email', mu.email,
               'last_read_at', cm2.last_read_at
             )
             ORDER BY mu.full_name
           ) AS members
         FROM conversation_members cm2
         JOIN member_conversations mc ON mc.id = cm2.conversation_id
         JOIN users mu ON mu.id = cm2.user_id
         GROUP BY cm2.conversation_id
       )
       SELECT
         mc.id,
         mc.name,
         mc.type,
         mc.created_by,
         mc.created_at,
         mc.updated_at,
         mc.last_read_at,
         mc.muted,
         mc.mention_only,
         COALESCE(uc.unread_count, 0) AS unread_count,
         COALESCE(pc.pin_count, 0) AS pin_count,
         lm.last_message,
         COALESCE(ml.members, '[]'::jsonb) AS members
       FROM member_conversations mc
       LEFT JOIN unread_counts uc ON uc.conversation_id = mc.id
       LEFT JOIN pin_counts pc ON pc.conversation_id = mc.id
       LEFT JOIN last_messages lm ON lm.conversation_id = mc.id
       LEFT JOIN member_lists ml ON ml.conversation_id = mc.id
       WHERE ($2::timestamptz IS NULL OR mc.updated_at < $2::timestamptz)
       ORDER BY mc.updated_at DESC, mc.id DESC
       LIMIT $3`,
      [access.user_id, cursorIso, search ? 200 : limit]
    );

    let conversations: Array<Record<string, unknown>> = (res.rows as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      members: Array.isArray(row.members) ? row.members : [],
    }));

    if (search) {
      const lc = search.toLowerCase();
      conversations = conversations.filter((c) => {
        if (c.name && String(c.name).toLowerCase().includes(lc)) return true;
        const members = c.members as Array<{ full_name?: string }> | null;
        return members?.some((m) => String(m.full_name || "").toLowerCase().includes(lc));
      });
    }

    const nextCursor =
      !search && conversations.length >= limit
        ? String(conversations[conversations.length - 1]?.updated_at || "") || null
        : null;
    return NextResponse.json(
      { conversations, next_cursor: nextCursor },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("chat/conversations GET", error);
    return NextResponse.json({ error: "Failed to load conversations" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const type = String(body.type || "direct");
    const rawMembers = Array.isArray(body.member_ids) ? body.member_ids : null;
    const rawName = typeof body.name === "string" ? body.name.trim() : "";
    const name = rawName ? rawName.slice(0, 120) : null;

    if (!["direct", "group"].includes(type)) {
      return NextResponse.json({ error: "Invalid type" }, { status: 400 });
    }
    if (!rawMembers || rawMembers.length === 0) {
      return NextResponse.json({ error: "member_ids required" }, { status: 400 });
    }
    const parsedIds = rawMembers.map((id) => parsePositiveInt(id));
    if (parsedIds.some((id) => id === null)) {
      return NextResponse.json({ error: "member_ids must be valid positive user ids." }, { status: 400 });
    }
    const allMembers = Array.from(new Set([Number(access.user_id), ...(parsedIds as number[])]));
    if (allMembers.length > 100) {
      return NextResponse.json({ error: "Maximum 100 members allowed." }, { status: 400 });
    }

    if (type === "direct" && allMembers.length !== 2) {
      return NextResponse.json({ error: "Direct chat requires exactly 2 distinct members" }, { status: 400 });
    }
    if (type === "group" && allMembers.length < 2) {
      return NextResponse.json({ error: "Group chat needs at least 2 members" }, { status: 400 });
    }

    // Verify all invited users exist and are active
    const targetIds = allMembers.filter((id) => id !== Number(access.user_id));
    const usersRes = await query(
      `SELECT id, full_name FROM users WHERE id = ANY($1::bigint[]) AND COALESCE(is_active, TRUE) = TRUE`,
      [allMembers]
    );
    const activeIds = new Set((usersRes.rows as Array<{ id: number | string }>).map((r) => Number(r.id)));
    if (targetIds.some((id) => !activeIds.has(id))) {
      return NextResponse.json({ error: "One or more selected users are invalid or inactive." }, { status: 400 });
    }

    if (type === "direct") {
      const existingRes = await query(
        `SELECT c.id
         FROM conversations c
         WHERE c.type = 'direct'
           AND (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) = 2
           AND EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = c.id AND cm.user_id = $1)
           AND EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = c.id AND cm.user_id = $2)
         LIMIT 1`,
        [allMembers[0], allMembers[1]]
      );
      if (existingRes.rowCount && existingRes.rowCount > 0) {
        return NextResponse.json({ conversation_id: existingRes.rows[0].id, existing: true });
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const convRes = await client.query(
        `INSERT INTO conversations (name, type, created_by) VALUES ($1, $2, $3) RETURNING id`,
        [name, type, access.user_id]
      );
      const convId = Number((convRes.rows[0] as { id: number | string }).id);

      for (const uid of allMembers) {
        await client.query(
          `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [convId, uid]
        );
      }

      const creatorRow = (usersRes.rows as Array<{ id: number | string; full_name: string }>).find(
        (m) => Number(m.id) === Number(access.user_id)
      );
      const creatorName = creatorRow?.full_name || "Someone";
      const systemMsg =
        type === "group"
          ? `${creatorName} created the group "${name || "Unnamed group"}"`
          : `${creatorName} started a conversation`;

      await client.query(
        `INSERT INTO messages (conversation_id, sender_id, content, is_system) VALUES ($1, $2, $3, TRUE)`,
        [convId, access.user_id, systemMsg]
      );
      await client.query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [convId]);
      await client.query("COMMIT");

      publishChatEvent("conversation.updated", convId, { action: "created", type, name });
      return NextResponse.json({ conversation_id: convId, existing: false }, { status: 201 });
    } catch (txErr) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("chat/conversations POST", error);
    return NextResponse.json({ error: "Failed to create conversation" }, { status: 500 });
  }
}
