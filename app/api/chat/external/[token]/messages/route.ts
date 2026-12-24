import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { hashExternalInviteToken } from "@/lib/chat/externalInvite";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { publishChatEvent } from "@/lib/chat/realtimeBus";
import { BOT_EMAIL } from "@/lib/recruitmentIntelligence/delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type InviteRow = {
  id: number;
  conversation_id: number;
  external_name: string;
  expires_at: string;
  revoked_at: string | null;
  created_by: number;
  created_at: string;
};

async function loadActiveInviteByToken(token: string): Promise<InviteRow | null> {
  if (!token || token.length < 16) return null;
  const tokenHash = hashExternalInviteToken(token);
  const res = await query(
    `SELECT id, conversation_id, external_name, expires_at, revoked_at, created_by, created_at
     FROM chat_external_invites
     WHERE token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );
  const invite = res.rows[0] as InviteRow | undefined;
  if (!invite || invite.revoked_at || new Date(invite.expires_at).getTime() < Date.now()) {
    return null;
  }
  return invite;
}

export async function GET(request: Request, { params }: { params: { token: string } }) {
  const token = String(params.token || "").trim();
  if (!token || token.length < 16) return NextResponse.json({ error: "Invalid token." }, { status: 400 });

  const rate = checkSlidingRateLimit(`ext-chat-get:${getClientIp(request)}:${token.slice(0, 12)}`, 60, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec), "Cache-Control": "no-store" } }
    );
  }

  try {
    const invite = await loadActiveInviteByToken(token);
    if (!invite) {
      return NextResponse.json(
        { error: "This chat invite link is invalid, revoked, or expired." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const url = new URL(request.url);
    const limitRaw = Number(url.searchParams.get("limit"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.trunc(limitRaw), 100) : 60;

    // Scope strictly to post-invite, non-deleted, top-level, non-bot messages; omit internal attachments & sender_id.
    const rows = await query(
      `
      SELECT
        m.id,
        m.content,
        m.created_at,
        CASE
          WHEN m.content LIKE 'External • %' THEN FALSE
          ELSE m.is_system
        END AS is_system,
        CASE
          WHEN m.content LIKE 'External • %' THEN split_part(substring(m.content FROM 12), ':', 1)
          ELSE u.full_name
        END AS sender_name
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = $1
        AND m.created_at >= $2::timestamptz
        AND m.parent_message_id IS NULL
        AND m.deleted_at IS NULL
        AND u.email <> $3
        AND m.content NOT ILIKE '%@Aasthix%'
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT $4
      `,
      [invite.conversation_id, invite.created_at, BOT_EMAIL, limit]
    );

    return NextResponse.json(
      { messages: rows.rows.reverse(), external_name: invite.external_name },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("chat/external/[token]/messages GET", error);
    return NextResponse.json({ error: "Failed to load messages." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { token: string } }) {
  const token = String(params.token || "").trim();
  if (!token || token.length < 16) return NextResponse.json({ error: "Invalid token." }, { status: 400 });

  const rate = checkSlidingRateLimit(`ext-chat-post:${getClientIp(request)}:${token.slice(0, 12)}`, 20, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many messages. Please slow down." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec), "Cache-Control": "no-store" } }
    );
  }

  try {
    const invite = await loadActiveInviteByToken(token);
    if (!invite) {
      return NextResponse.json(
        { error: "This chat invite link is invalid, revoked, or expired." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const content = String((body as { content?: unknown } | null)?.content || "").trim();
    if (!content) return NextResponse.json({ error: "Message cannot be empty." }, { status: 400 });
    if (content.length > 1500) return NextResponse.json({ error: "Message too long." }, { status: 400 });

    const formatted = `External • ${invite.external_name}: ${content}`;
    const ins = await query(
      `INSERT INTO messages (conversation_id, sender_id, content, is_system)
       VALUES ($1, $2, $3, FALSE)
       RETURNING id, conversation_id, sender_id, content, is_system, created_at`,
      [invite.conversation_id, invite.created_by, formatted]
    );
    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [invite.conversation_id]);
    const row = ins.rows[0] as Record<string, unknown>;
    publishChatEvent("message.created", Number(invite.conversation_id), {
      ...row,
      sender_name: `${invite.external_name} (External Guest)`,
    });
    return NextResponse.json({ operation_status: "success", message_id: Number(row?.id || 0) }, { status: 201 });
  } catch (error) {
    console.error("chat/external/[token]/messages POST", error);
    return NextResponse.json({ error: "Failed to send message." }, { status: 500 });
  }
}
