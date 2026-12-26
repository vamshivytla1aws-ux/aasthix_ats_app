import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { BOARD_PERMISSION_KEYS } from "@/lib/rbac";
import { generateInviteToken, hashInviteToken } from "@/lib/inviteToken";
import { writeAuditLog } from "@/lib/auditLog";
import { INVITE_ROLES } from "@/lib/rbacConstants";
import { buildPublicUrl } from "@/lib/publicUrl";
import { parsePositiveInt } from "@/lib/security";
import { requireAccessControlManager } from "@/lib/admin/accessAuth";
import { sendInviteEmail } from "@/lib/admin/inviteEmail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const auth = await requireAccessControlManager();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const url = new URL(request.url);
    const rawLimit = Number(url.searchParams.get("limit"));
    const rawOffset = Number(url.searchParams.get("offset"));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.trunc(rawLimit)) : 100;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;
    const status = (url.searchParams.get("status") || "").trim().toLowerCase();

    const where: string[] = ["TRUE"];
    if (status === "pending") where.push("accepted_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()");
    else if (status === "accepted") where.push("accepted_at IS NOT NULL");
    else if (status === "revoked") where.push("revoked_at IS NOT NULL");
    else if (status === "expired") where.push("accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= NOW()");
    const whereSql = `WHERE ${where.join(" AND ")}`;

    const countRes = await query(`SELECT COUNT(*)::int AS cnt FROM user_invites ${whereSql}`);
    const total = Number((countRes.rows[0] as { cnt?: number })?.cnt ?? 0);

    const res = await query(
      `SELECT id, email, role, access_scope, expires_at, created_at, accepted_at,
              sent_at, send_provider, message_id, delivery_error, revoked_at, updated_at,
              permission_overrides
       FROM user_invites
       ${whereSql}
       ORDER BY created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
    return NextResponse.json({ invites: res.rows, total, limit, offset }, { headers: NO_STORE_HEADERS });
  } catch (e) {
    console.error("admin invites GET", e);
    return NextResponse.json({ error: "Failed to list invites" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAccessControlManager();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const body = (await request.json().catch(() => ({}))) as {
      email?: string;
      role?: string;
      access_scope?: string;
      permission_overrides?: Record<string, boolean>;
    };
    const { email, role, access_scope, permission_overrides } = body;

    if (!email?.trim()) {
      return NextResponse.json({ error: "email is required" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const r = (role || "user").toLowerCase();
    const scope = String(access_scope || "own").toLowerCase();
    if (!new Set(["own", "team", "all"]).has(scope)) {
      return NextResponse.json({ error: "access_scope must be own, team, or all" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (!(INVITE_ROLES as readonly string[]).includes(r)) {
      return NextResponse.json({ error: `role must be one of: ${INVITE_ROLES.join(", ")}` }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const emailNorm = email.trim().toLowerCase();
    const safeOverrides = Object.fromEntries(
      Object.entries(permission_overrides || {})
        .filter(([key]) => BOARD_PERMISSION_KEYS.includes(key as (typeof BOARD_PERMISSION_KEYS)[number]))
        .filter(([key, allowed]) => auth.isOwner || !(key === "access_control.manage" && allowed === true))
        .map(([key, allowed]) => [key, Boolean(allowed)]),
    );
    const existing = await query(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [emailNorm]);
    if (existing.rowCount && existing.rowCount > 0) {
      return NextResponse.json({ error: "User with this email already exists" }, { status: 409, headers: NO_STORE_HEADERS });
    }

    const raw = generateInviteToken();
    const tokenHash = hashInviteToken(raw);
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    await query(`DELETE FROM user_invites WHERE lower(email) = lower($1) AND accepted_at IS NULL`, [emailNorm]);
    await query(
      `INSERT INTO user_invites (email, token_hash, role, access_scope, expires_at, created_by_user_id, permission_overrides, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())`,
      [emailNorm, tokenHash, r, scope, expiresAt, auth.access.user_id, JSON.stringify(safeOverrides)],
    );

    const inviteUrl = buildPublicUrl(`/invite/accept?token=${encodeURIComponent(raw)}`);
    const delivery = await sendInviteEmail(emailNorm, r, scope, inviteUrl, expiresAt);
    await query(
      `UPDATE user_invites SET sent_at = CASE WHEN $2 THEN NOW() ELSE sent_at END,
              send_provider = $3, message_id = $4, delivery_error = $5, updated_at = NOW()
       WHERE token_hash = $1`,
      [
        tokenHash,
        delivery.sent,
        delivery.sent ? delivery.provider : null,
        delivery.sent ? delivery.messageId || null : null,
        delivery.sent ? null : delivery.detail || delivery.reason,
      ],
    );

    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "auth.invite.created",
      metadata: { email: emailNorm, role: r, access_scope: scope, override_keys: Object.keys(safeOverrides), delivery_sent: delivery.sent },
    });

    return NextResponse.json({ inviteUrl, expiresAt: expiresAt.toISOString(), delivery }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (e) {
    console.error("admin invites POST", e);
    return NextResponse.json({ error: "Failed to create invite" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requireAccessControlManager();
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const body = (await request.json().catch(() => ({}))) as { id?: unknown; action?: "resend" | "revoke" | "extend"; days?: unknown };
    const id = parsePositiveInt(body.id);
    if (!id) return NextResponse.json({ error: "Valid invite id is required" }, { status: 400, headers: NO_STORE_HEADERS });
    const current = await query(`SELECT id, email, role, access_scope, accepted_at, revoked_at FROM user_invites WHERE id = $1`, [id]);
    if (!current.rowCount) return NextResponse.json({ error: "Invite not found" }, { status: 404, headers: NO_STORE_HEADERS });
    if (current.rows[0].accepted_at) return NextResponse.json({ error: "Accepted invites cannot be changed" }, { status: 409, headers: NO_STORE_HEADERS });
    if (body.action === "revoke") {
      await query(`UPDATE user_invites SET revoked_at = NOW(), updated_at = NOW() WHERE id = $1`, [id]);
      await writeAuditLog({ actorUserId: auth.access.user_id, action: "auth.invite.revoked", metadata: { invite_id: id } });
      return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
    }
    const rawDays = Number(body.days);
    const days = Number.isFinite(rawDays) ? Math.min(14, Math.max(1, Math.round(rawDays))) : 1;
    if (body.action === "extend") {
      if (current.rows[0].revoked_at) {
        return NextResponse.json({ error: "Revoked invites cannot be extended. Resend a fresh invite instead." }, { status: 409, headers: NO_STORE_HEADERS });
      }
      const extended = await query(
        `UPDATE user_invites SET expires_at = GREATEST(expires_at, NOW()) + ($2 * INTERVAL '1 day'), updated_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING expires_at`,
        [id, days],
      );
      await writeAuditLog({ actorUserId: auth.access.user_id, action: "auth.invite.extended", metadata: { invite_id: id, days } });
      return NextResponse.json({ ok: true, expiresAt: extended.rows[0].expires_at }, { headers: NO_STORE_HEADERS });
    }
    if (body.action !== "resend") return NextResponse.json({ error: "Unsupported action" }, { status: 400, headers: NO_STORE_HEADERS });
    const raw = generateInviteToken();
    const tokenHash = hashInviteToken(raw);
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    const row = current.rows[0] as { email: string; role: string; access_scope: string };
    const inviteUrl = buildPublicUrl(`/invite/accept?token=${encodeURIComponent(raw)}`);
    const delivery = await sendInviteEmail(row.email, row.role, row.access_scope, inviteUrl, expiresAt);
    await query(
      `UPDATE user_invites SET token_hash=$2, expires_at=$3, revoked_at=NULL, sent_at=CASE WHEN $4 THEN NOW() ELSE sent_at END, send_provider=$5, message_id=$6, delivery_error=$7, updated_at=NOW() WHERE id=$1`,
      [
        id,
        tokenHash,
        expiresAt,
        delivery.sent,
        delivery.sent ? delivery.provider : null,
        delivery.sent ? delivery.messageId || null : null,
        delivery.sent ? null : delivery.detail || delivery.reason,
      ],
    );
    await writeAuditLog({ actorUserId: auth.access.user_id, action: "auth.invite.resent", metadata: { invite_id: id, delivery_sent: delivery.sent } });
    return NextResponse.json({ ok: delivery.sent, inviteUrl, expiresAt: expiresAt.toISOString(), delivery }, { status: delivery.sent ? 200 : 502, headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("admin invites PATCH", error);
    return NextResponse.json({ error: "Failed to update invite" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
