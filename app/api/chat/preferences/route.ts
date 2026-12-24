import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const userPrefRes = await query(
      `SELECT
         mention_only,
         desktop_sound,
         desktop_toast,
         email_digest,
         email_digest_frequency
       FROM chat_user_preferences
       WHERE user_id = $1
       LIMIT 1`,
      [access.user_id]
    );

    const convoPrefRes = await query(
      `SELECT cp.conversation_id, cp.muted, cp.mention_only, cp.updated_at
       FROM chat_conversation_preferences cp
       JOIN conversation_members cm ON cm.conversation_id = cp.conversation_id AND cm.user_id = cp.user_id
       WHERE cp.user_id = $1`,
      [access.user_id]
    );

    return NextResponse.json(
      {
        user: userPrefRes.rows[0] ?? {
          mention_only: false,
          desktop_sound: true,
          desktop_toast: true,
          email_digest: false,
          email_digest_frequency: "daily",
        },
        conversations: convoPrefRes.rows,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("chat/preferences GET", error);
    return NextResponse.json({ error: "Failed to load preferences" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    if (body.user && typeof body.user === "object") {
      const user = body.user as Record<string, unknown>;
      await query(
        `INSERT INTO chat_user_preferences (
           user_id,
           mention_only,
           desktop_sound,
           desktop_toast,
           email_digest,
           email_digest_frequency,
           updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (user_id)
         DO UPDATE SET
           mention_only = EXCLUDED.mention_only,
           desktop_sound = EXCLUDED.desktop_sound,
           desktop_toast = EXCLUDED.desktop_toast,
           email_digest = EXCLUDED.email_digest,
           email_digest_frequency = EXCLUDED.email_digest_frequency,
           updated_at = NOW()`,
        [
          access.user_id,
          Boolean(user.mention_only),
          user.desktop_sound !== false,
          user.desktop_toast !== false,
          Boolean(user.email_digest),
          ["off", "daily", "weekly"].includes(String(user.email_digest_frequency))
            ? String(user.email_digest_frequency)
            : "daily",
        ]
      );
    }

    const conversations = Array.isArray(body.conversations) ? body.conversations.slice(0, 100) : [];
    for (const pref of conversations) {
      const conversationId = parsePositiveInt((pref as { conversation_id?: unknown })?.conversation_id);
      if (!conversationId) continue;
      const member = await query(
        `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
        [conversationId, access.user_id]
      );
      if (!member.rowCount) {
        return NextResponse.json({ error: "Not a member of the specified conversation." }, { status: 403 });
      }
      await query(
        `INSERT INTO chat_conversation_preferences (
           conversation_id,
           user_id,
           muted,
           mention_only,
           updated_at
         )
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (conversation_id, user_id)
         DO UPDATE SET
           muted = EXCLUDED.muted,
           mention_only = EXCLUDED.mention_only,
           updated_at = NOW()`,
        [conversationId, access.user_id, Boolean(pref?.muted), Boolean(pref?.mention_only)]
      );
    }

    return NextResponse.json({
      operation_status: "success",
      user_message: "Chat preferences updated.",
    });
  } catch (error) {
    console.error("chat/preferences PUT", error);
    return NextResponse.json({ error: "Failed to update preferences" }, { status: 500 });
  }
}
