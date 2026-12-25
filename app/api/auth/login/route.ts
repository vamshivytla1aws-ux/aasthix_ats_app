import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { query } from "@/lib/db";
import { passwordSetupCookieName, passwordSetupSessionSeconds, signAuthToken, signPasswordSetupToken, tokenCookieName } from "@/lib/auth";
import { writeAuditLog } from "@/lib/auditLog";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_PER_IP = 20;
const LOGIN_MAX_PER_IP_EMAIL = 8;

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") || "";
    let email: string | undefined;
    let password: string | undefined;
    let redirectTo: string | undefined;
    let next: string | undefined;
    let portal: string | undefined;

    if (contentType.includes("application/json")) {
      const body = (await request.json()) as { email?: string; password?: string; redirect_to?: string; next?: string; portal?: string };
      email = body.email;
      password = body.password;
      redirectTo = body.redirect_to;
      next = body.next;
      portal = body.portal;
    } else {
      const form = await request.formData();
      email = String(form.get("email") || "");
      password = String(form.get("password") || "");
      redirectTo = String(form.get("redirect_to") || "");
      portal = String(form.get("portal") || "");
    }

    if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
      return NextResponse.json({ error: "email and password are required" }, { status: 400 });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const clientIp = getClientIp(request);
    const ipLimit = checkSlidingRateLimit(`auth:login:ip:${clientIp}`, LOGIN_MAX_PER_IP, LOGIN_WINDOW_MS);
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { error: "Too many login attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(ipLimit.retryAfterSec), "Cache-Control": "no-store" } }
      );
    }
    const emailLimit = checkSlidingRateLimit(
      `auth:login:ip-email:${clientIp}:${normalizedEmail}`,
      LOGIN_MAX_PER_IP_EMAIL,
      LOGIN_WINDOW_MS
    );
    if (!emailLimit.allowed) {
      return NextResponse.json(
        { error: "Too many login attempts for this account. Please try again later." },
        { status: 429, headers: { "Retry-After": String(emailLimit.retryAfterSec), "Cache-Control": "no-store" } }
      );
    }

    const result = await query(
      `SELECT id, email, full_name, password_hash, COALESCE(is_active, true) AS is_active,
              COALESCE(token_version, 1) AS token_version, role, employment_status,
              temporary_password_expires_at, temporary_password_expires_at <= NOW() AS temporary_password_expired
       FROM users WHERE email = $1`,
      [normalizedEmail]
    );

    if (result.rowCount === 0) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }

    const user = result.rows[0] as {
      id: number;
      email: string;
      full_name: string;
      password_hash: string | null;
      is_active: boolean;
      token_version: number;
      role: string;
      employment_status: string | null;
      temporary_password_expires_at: Date | null;
      temporary_password_expired: boolean | null;
    };

    if (!user.is_active) {
      return NextResponse.json({ error: "This account has been deactivated" }, { status: 403 });
    }

    if (!user.password_hash) {
      return NextResponse.json({ error: "Account not configured for password login" }, { status: 400 });
    }

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }
    if (portal === "employee" && user.role !== "employee") {
      return NextResponse.json({ error: "Use HR / recruitment sign in for this account." }, { status: 403 });
    }
    if (user.role === "employee" && ["inactive", "resigned"].includes(user.employment_status || "")) {
      return NextResponse.json({ error: "Employee access is inactive. Contact HR." }, { status: 403 });
    }

    const claims = { user_id: user.id, email: user.email, token_version: user.token_version };
    const reqUrl = new URL(request.url);
    const destination = redirectTo || next;
    const safeDestination = typeof destination === "string" && destination.startsWith("/") &&
      !destination.startsWith("//") && !/[\\\u0000-\u001f]/.test(destination) ? destination : undefined;
    const cookieOptions = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };
    if (user.temporary_password_expires_at) {
      if (user.temporary_password_expired) {
        return NextResponse.json({ error: "Your temporary password expired. Ask your administrator or HR for a new one." }, { status: 401 });
      }
      const token = await signPasswordSetupToken(claims);
      const setupUrl = new URL(user.role === "employee" && portal === "employee" ? "/employee/login" : "/login", reqUrl.origin);
      setupUrl.searchParams.set("setup", "1");
      if (safeDestination) setupUrl.searchParams.set("next", safeDestination);
      const setupPath = setupUrl.pathname + setupUrl.search;
      const res = contentType.includes("application/json")
        ? NextResponse.json({ requiresPasswordChange: true, setupPath })
        : NextResponse.redirect(setupUrl, { status: 303 });
      res.headers.set("Cache-Control", "no-store");
      res.cookies.set(tokenCookieName(), "", { ...cookieOptions, maxAge: 0 });
      res.cookies.set(passwordSetupCookieName, token, { ...cookieOptions, maxAge: passwordSetupSessionSeconds });
      return res;
    }
    const token = await signAuthToken(claims);

    await writeAuditLog({
      actorUserId: user.id,
      action: "auth.login",
      metadata: { email: user.email },
    });

    const redirectPath = redirectTo && (user.role === "employee" ? "/hrms" : safeDestination);
    const res = redirectPath
      ? NextResponse.redirect(new URL(redirectPath, reqUrl.origin), { status: 303 })
      : NextResponse.json({ user: { id: user.id, email: user.email, full_name: user.full_name } });
    res.cookies.set(passwordSetupCookieName, "", { ...cookieOptions, maxAge: 0 });
    res.cookies.set(tokenCookieName(), token, {
      ...cookieOptions,
      maxAge: 60 * 60 * 24 * 7,
    });
    return res;
  } catch (error) {
    console.error("Error logging in", error);
    return NextResponse.json({ error: "Failed to login" }, { status: 500 });
  }
}
