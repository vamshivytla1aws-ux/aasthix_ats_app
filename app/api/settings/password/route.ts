import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { signAuthToken, tokenCookieName } from "@/lib/auth";
import { getAuthAccess } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

/**
 * PATCH /api/settings/password
 * Change current user's password, bump token_version, and revoke all PATs.
 */
export async function PATCH(request: Request) {
  try {
    const access = await getAuthAccess();
    if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });

    const rl = checkSlidingRateLimit(`settings:password:${access.user_id}`, 8, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many password change attempts. Please wait a minute." },
        { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
      );
    }

    const body = (await request.json().catch(() => null)) as { current_password?: unknown; new_password?: unknown } | null;
    const currentPassword = typeof body?.current_password === "string" ? body.current_password : "";
    const newPassword = typeof body?.new_password === "string" ? body.new_password : "";

    if (!currentPassword || !newPassword) {
      return NextResponse.json({ error: "Both passwords required" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (currentPassword.length > 200 || newPassword.length > 200) {
      return NextResponse.json({ error: "Password exceeds maximum length" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (newPassword.length < 8) {
      return NextResponse.json({ error: "Password must be at least 8 characters" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const userRes = await query(`SELECT password_hash FROM users WHERE id = $1`, [access.user_id]);
    if (userRes.rowCount === 0) {
      return NextResponse.json({ error: "User not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const storedHash = (userRes.rows[0] as { password_hash: string | null }).password_hash;
    if (!storedHash) {
      return NextResponse.json(
        { error: "No password is set on this account. Use the password setup flow." },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }

    const bcrypt = await import("bcryptjs");
    const valid = await bcrypt.compare(currentPassword, storedHash);
    if (!valid) {
      return NextResponse.json({ error: "Current password is incorrect" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    const result = await query(
      `UPDATE users SET password_hash = $1, token_version = COALESCE(token_version, 1) + 1, updated_at = NOW()
       WHERE id = $2 AND password_hash IS NOT DISTINCT FROM $3 AND temporary_password_expires_at IS NULL
       RETURNING id, email, COALESCE(token_version, 1) AS token_version`,
      [newHash, access.user_id, storedHash],
    );
    if (!result.rows.length) {
      return NextResponse.json({ error: "Your password changed. Sign in again." }, { status: 409, headers: NO_STORE_HEADERS });
    }

    // Revoke all Personal Access Tokens on password change.
    await query(`DELETE FROM personal_access_tokens WHERE user_id = $1`, [access.user_id]).catch(() => {});

    await writeAuditLog({
      actorUserId: access.user_id,
      action: "auth.password_changed",
      metadata: { pat_revoked: true },
    }).catch(() => {});

    const row = result.rows[0] as { id: number; email: string; token_version: number };
    const refreshedToken = await signAuthToken({
      user_id: Number(row.id),
      email: String(row.email || access.email),
      token_version: Number(row.token_version),
    });
    const res = NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
    res.cookies.set(tokenCookieName(), refreshedToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });
    return res;
  } catch (error) {
    console.error("settings/password PATCH", error);
    return NextResponse.json({ error: "Failed to change password" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
