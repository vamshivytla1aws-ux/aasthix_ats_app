import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { hashExternalInviteToken } from "@/lib/chat/externalInvite";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: { token: string } }) {
  const ip = getClientIp(request);
  const token = String(params.token || "").trim();
  if (!token || token.length < 16) {
    return NextResponse.json({ error: "Invalid token." }, { status: 400 });
  }
  const rate = checkSlidingRateLimit(`ext-chat-info:${ip}:${token.slice(0, 12)}`, 60, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec), "Cache-Control": "no-store" } }
    );
  }

  try {
    const tokenHash = hashExternalInviteToken(token);
    const res = await query(
      `
      SELECT i.id, i.external_name, i.expires_at, i.revoked_at, i.conversation_id, c.name AS conversation_name
      FROM chat_external_invites i
      JOIN conversations c ON c.id = i.conversation_id
      WHERE i.token_hash = $1
      LIMIT 1
      `,
      [tokenHash]
    );
    const invite = res.rows[0] as
      | { id: number; external_name: string; expires_at: string; revoked_at: string | null; conversation_id: number; conversation_name: string | null }
      | undefined;
    if (!invite || invite.revoked_at || new Date(invite.expires_at).getTime() < Date.now()) {
      return NextResponse.json(
        { error: "This chat invite link is invalid, revoked, or expired." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      {
        invite: {
          id: invite.id,
          external_name: invite.external_name,
          conversation_id: invite.conversation_id,
          conversation_name: invite.conversation_name,
          expires_at: invite.expires_at,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("chat/external/[token] GET", error);
    return NextResponse.json({ error: "Failed to load invite." }, { status: 500 });
  }
}
