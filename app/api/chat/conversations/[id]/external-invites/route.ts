import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { generateExternalInviteToken, hashExternalInviteToken } from "@/lib/chat/externalInvite";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";
import { sendTransactionalEmail } from "@/lib/sendTransactionalEmail";
import { escapeHtml, parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function resolveInviteOrigin(request: Request): string | null {
  const configured = String(process.env.NEXT_PUBLIC_APP_URL || "").trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      return null;
    }
  }
  if (process.env.NODE_ENV === "production") return null;
  return new URL(request.url).origin;
}

async function assertMember(conversationId: number, userId: number) {
  const r = await query(`SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`, [
    conversationId,
    userId,
  ]);
  return r.rowCount > 0;
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const conversationId = parsePositiveInt(params.id);
    if (!conversationId) return NextResponse.json({ error: "Invalid conversation id." }, { status: 400 });
    if (!(await assertMember(conversationId, access.user_id))) {
      return NextResponse.json({ error: "Not a member of this conversation." }, { status: 403 });
    }

    const res = await query(
      `SELECT id, external_name, expires_at, revoked_at, created_at
       FROM chat_external_invites
       WHERE conversation_id = $1
       ORDER BY created_at DESC`,
      [conversationId]
    );
    return NextResponse.json({ invites: res.rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("chat/external-invites GET", error);
    return NextResponse.json({ error: "Failed to load invites." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const conversationId = parsePositiveInt(params.id);
    if (!conversationId) return NextResponse.json({ error: "Invalid conversation id." }, { status: 400 });
    if (!(await assertMember(conversationId, access.user_id))) {
      return NextResponse.json({ error: "Not a member of this conversation." }, { status: 403 });
    }

    const rate = checkSlidingRateLimit(`ext-invite:${access.user_id}`, 10, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many invite requests. Please wait a minute." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      );
    }

    const host = resolveInviteOrigin(request);
    if (!host) {
      return NextResponse.json(
        { error: "Canonical app URL (NEXT_PUBLIC_APP_URL) is not configured." },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }
    const externalName = String((body as { external_name?: unknown }).external_name || "").trim().slice(0, 120);
    if (!externalName) return NextResponse.json({ error: "External name is required." }, { status: 400 });
    const externalEmail = String((body as { external_email?: unknown }).external_email || "")
      .trim()
      .toLowerCase()
      .slice(0, 200);
    if (!externalEmail || !EMAIL_RE.test(externalEmail)) {
      return NextResponse.json({ error: "Please enter a valid external email." }, { status: 400 });
    }
    const expiryHoursRaw = Number((body as { expiry_hours?: unknown }).expiry_hours);
    const expiryHours =
      Number.isFinite(expiryHoursRaw) && expiryHoursRaw >= 1 && expiryHoursRaw <= 168
        ? Math.trunc(expiryHoursRaw)
        : 24;
    const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString();

    const token = generateExternalInviteToken();
    const tokenHash = hashExternalInviteToken(token);
    const inserted = await query(
      `INSERT INTO chat_external_invites (conversation_id, created_by, external_name, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5::timestamptz)
       RETURNING id, external_name, expires_at, created_at`,
      [conversationId, access.user_id, externalName, tokenHash, expiresAt]
    );
    const inviteRow = inserted.rows[0] as { id: number; external_name: string; expires_at: string; created_at: string };

    const inviteLink = `${host}/chat/external/${token}`;
    const convRes = await query(`SELECT name FROM conversations WHERE id = $1`, [conversationId]);
    const conversationName = String((convRes.rows?.[0] as { name?: string } | undefined)?.name || "Temporary chat");
    const inviterRes = await query(`SELECT full_name, email FROM users WHERE id = $1`, [access.user_id]);
    const inviterName = String((inviterRes.rows?.[0] as { full_name?: string } | undefined)?.full_name || "Aasthix user");
    const inviterEmail = String((inviterRes.rows?.[0] as { email?: string } | undefined)?.email || "");

    const subject = `Temporary chat invite: ${conversationName}`;
    const html = `
      <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a">
        <p>Hi ${escapeHtml(externalName)},</p>
        <p>${escapeHtml(inviterName)}${inviterEmail ? ` (${escapeHtml(inviterEmail)})` : ""} invited you to a temporary chat on Aasthix Chat.</p>
        <p><b>Conversation:</b> ${escapeHtml(conversationName)}</p>
        <p><b>Expires:</b> ${escapeHtml(new Date(expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))}</p>
        <p><a href="${escapeHtml(inviteLink)}" style="display:inline-block;padding:10px 14px;background:#0f766e;color:#fff;text-decoration:none;border-radius:8px">Open temporary chat</a></p>
        <p>If the button doesn't work, use this link:<br/><a href="${escapeHtml(inviteLink)}">${escapeHtml(inviteLink)}</a></p>
      </div>
    `;
    const text = `Hi ${externalName},\n\n${inviterName}${inviterEmail ? ` (${inviterEmail})` : ""} invited you to a temporary chat on Aasthix Chat.\nConversation: ${conversationName}\nExpires: ${new Date(expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}\n\nOpen link: ${inviteLink}`;
    const mail = await sendTransactionalEmail({ to: [externalEmail], subject, text, html });

    if (!mail.sent) {
      // Do not leave an un-delivered live invite or leak the raw token in a 502 response.
      await query(`DELETE FROM chat_external_invites WHERE id = $1`, [inviteRow.id]).catch(() => {});
      return NextResponse.json(
        {
          operation_status: "error",
          user_message: "Invite email could not be sent, so no active link was created.",
          email_send_status: "failed",
        },
        { status: 502 }
      );
    }

    await writeAuditLog({
      actorUserId: access.user_id,
      action: "chat.external_invite.created",
      metadata: { conversation_id: conversationId, invite_id: inviteRow.id, expiry_hours: expiryHours },
    });

    return NextResponse.json({
      operation_status: "success",
      user_message: "Temporary external chat invite sent.",
      invite: inviteRow,
      invite_link: inviteLink,
      email_send_status: "sent",
    });
  } catch (error) {
    console.error("chat/external-invites POST", error);
    return NextResponse.json({ error: "Failed to create external invite." }, { status: 500 });
  }
}
