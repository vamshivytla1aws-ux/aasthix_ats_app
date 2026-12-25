import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { pool } from "@/lib/db";
import { signAuthToken, tokenCookieName } from "@/lib/auth";
import { hashInviteToken } from "@/lib/inviteToken";
import { writeAuditLog } from "@/lib/auditLog";
import { BOARD_PERMISSION_KEYS, INVITE_ROLES } from "@/lib/rbac";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkSlidingRateLimit(`invite:accept:${ip}`, 15, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many invite attempts. Please try again shortly." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  try {
    const body = (await request.json().catch(() => null)) as {
      token?: unknown;
      password?: unknown;
      full_name?: unknown;
    } | null;

    const token = typeof body?.token === "string" ? body.token.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const fullName = typeof body?.full_name === "string" ? body.full_name.trim().slice(0, 120) : "";

    if (!token || !password || !fullName) {
      return NextResponse.json(
        { error: "token, password, and full_name are required" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    if (token.length > 256 || password.length > 200) {
      return NextResponse.json({ error: "Invalid input length" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (password.length < 8) {
      return NextResponse.json({ error: "Password must be at least 8 characters" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const tokenHash = hashInviteToken(token);
    const passwordHash = await bcrypt.hash(password, 12);

    const client = await pool.connect();
    let user: { id: number; email: string; full_name: string };
    let inviteId = 0;
    let email = "";
    try {
      await client.query("BEGIN");
      const invRes = await client.query(
        `SELECT id, email, role, access_scope, expires_at, accepted_at, revoked_at, created_by_user_id,
                COALESCE(permission_overrides, '{}'::jsonb) AS permission_overrides
         FROM user_invites
         WHERE token_hash = $1
         FOR UPDATE`,
        [tokenHash],
      );
      if (invRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Invalid or expired invite" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      const inv = invRes.rows[0] as {
        id: number;
        email: string;
        role: string;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
        access_scope: "own" | "team" | "all";
        created_by_user_id: number | null;
        permission_overrides: Record<string, boolean>;
      };

      if (inv.accepted_at) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Invite already used" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      if (inv.revoked_at) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Invite has been revoked" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      if (new Date(inv.expires_at) < new Date()) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Invite expired" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      if (!(INVITE_ROLES as readonly string[]).includes(String(inv.role || "").toLowerCase())) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Invite role is no longer valid. Ask an owner to resend." }, { status: 409, headers: NO_STORE_HEADERS });
      }

      email = inv.email.trim().toLowerCase();
      inviteId = inv.id;
      const exists = await client.query(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [email]);
      if (exists.rowCount && exists.rowCount > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "An account with this email already exists" }, { status: 409, headers: NO_STORE_HEADERS });
      }

      const userRes = await client.query(
        `INSERT INTO users (full_name, email, password_hash, role, access_scope, invited_by_user_id, first_login_completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         RETURNING id, email, full_name`,
        [fullName, email, passwordHash, inv.role, inv.access_scope, inv.created_by_user_id],
      );
      user = userRes.rows[0] as { id: number; email: string; full_name: string };

      for (const [permissionKey, allowed] of Object.entries(inv.permission_overrides || {})) {
        if (!BOARD_PERMISSION_KEYS.includes(permissionKey as (typeof BOARD_PERMISSION_KEYS)[number])) continue;
        await client.query(
          `INSERT INTO user_permissions (user_id, permission_key, allowed)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed, updated_at = NOW()`,
          [user.id, permissionKey, Boolean(allowed)],
        );
      }

      const upd = await client.query(
        `UPDATE user_invites SET accepted_at = NOW() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL`,
        [inv.id],
      );
      if (!upd.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Invite is no longer active." }, { status: 409, headers: NO_STORE_HEADERS });
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    const jwt = await signAuthToken({ user_id: user.id, email: user.email });
    const res = NextResponse.json({ user }, { status: 201, headers: NO_STORE_HEADERS });
    res.cookies.set(tokenCookieName(), jwt, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });

    await writeAuditLog({
      actorUserId: user.id,
      action: "auth.invite.accepted",
      metadata: { email, invite_id: inviteId },
    });

    return res;
  } catch (error: unknown) {
    const err = error as { code?: string };
    if (err?.code === "23505") {
      return NextResponse.json({ error: "Email already exists" }, { status: 409, headers: NO_STORE_HEADERS });
    }
    console.error("accept-invite", error);
    return NextResponse.json({ error: "Failed to accept invite" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
