import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { writeAuditLog } from "@/lib/auditLog";
import { passwordSetupCookieName, signAuthToken, tokenCookieName, verifyPasswordSetupToken } from "@/lib/auth";
import { query } from "@/lib/db";
import { setupPasswordError } from "@/lib/passwordSetupValidation";

export const runtime = "nodejs";

const eligibleAccount = `id = $1 AND COALESCE(token_version, 1) = $2 AND email = $3
  AND temporary_password_expires_at > NOW() AND COALESCE(is_active, true)
  AND (role <> 'employee' OR COALESCE(employment_status, 'active') NOT IN ('inactive', 'resigned'))`;
const cookieOptions = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

function sessionExpired() {
  const response = NextResponse.json({ error: "This password setup session expired or was replaced. Sign in again with your latest temporary password.", signInAgain: true }, { status: 401 });
  response.cookies.set(passwordSetupCookieName, "", { ...cookieOptions, maxAge: 0 });
  return response;
}

export async function POST(request: Request) {
  const setupToken = cookies().get(passwordSetupCookieName)?.value;
  const claims = setupToken ? await verifyPasswordSetupToken(setupToken).catch(() => null) : null;
  if (!claims) return sessionExpired();

  const body = request.headers.get("content-type")?.includes("application/json") ? await request.json().catch(() => null) : null;
  const password = typeof body?.password === "string" ? body.password : "";
  const error = setupPasswordError(password, body?.confirmation);
  if (error) return NextResponse.json({ error }, { status: 400 });

  try {
    const params = [claims.user_id, claims.token_version, claims.email];
    const account = await query(`SELECT password_hash FROM users WHERE ${eligibleAccount}`, params);
    const temporaryHash = account.rows[0]?.password_hash;
    if (!temporaryHash) return sessionExpired();
    if (await bcrypt.compare(password, temporaryHash)) {
      return NextResponse.json({ error: "Choose a password different from your temporary password." }, { status: 400 });
    }
    const hash = await bcrypt.hash(password, 12);
    const nextVersion = claims.token_version + 1;
    const sessionToken = await signAuthToken({ ...claims, token_version: nextVersion });
    const changed = await query(
      `UPDATE users SET password_hash = $4, temporary_password_expires_at = NULL,
          first_login_completed_at = COALESCE(first_login_completed_at, NOW()), token_version = $5, updated_at = NOW()
       WHERE ${eligibleAccount} AND password_hash = $6 RETURNING id`,
      [...params, hash, nextVersion, temporaryHash]
    );
    if (!changed.rows.length) return sessionExpired();

    await writeAuditLog({ actorUserId: claims.user_id, action: "auth.password_setup_completed" });
    const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(passwordSetupCookieName, "", { ...cookieOptions, maxAge: 0 });
    response.cookies.set(tokenCookieName(), sessionToken, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 });
    return response;
  } catch (error) {
    console.error("Unable to complete password setup", error);
    return NextResponse.json({ error: "Could not save your password. Try again." }, { status: 500 });
  }
}
