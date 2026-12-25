import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getAuthAccess } from "@/lib/rbac";
import { buildPublicUrl } from "@/lib/publicUrl";
import { completeGoogleOAuth } from "@/lib/services/googleCalendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function redirectToSettings(message: string) {
  const url = new URL(buildPublicUrl("/settings"));
  url.searchParams.set("calendar", message);
  return url;
}

function redirectWithCleanup(message: string) {
  const res = NextResponse.redirect(redirectToSettings(message));
  res.cookies.set("google_calendar_oauth_state", "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 0,
    path: "/",
  });
  return res;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export async function GET(request: Request) {
  const access = await getAuthAccess();
  if (!access) return redirectWithCleanup("unauthorized");
  if (!access.permissions["settings.manage"]) {
    return redirectWithCleanup("forbidden");
  }

  const url = new URL(request.url);
  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    return redirectWithCleanup(oauthError === "access_denied" ? "access_denied" : "connect_failed");
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const rawCookieEntry = request.headers
    .get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("google_calendar_oauth_state="));
  const eqIdx = rawCookieEntry ? rawCookieEntry.indexOf("=") : -1;
  const cookie = eqIdx >= 0 ? rawCookieEntry!.slice(eqIdx + 1) : "";

  if (!code || !state || !cookie) {
    return redirectWithCleanup("missing_auth_state");
  }

  let decoded = "";
  try {
    decoded = decodeURIComponent(cookie);
  } catch {
    return redirectWithCleanup("invalid_auth_state");
  }
  const [cookieUserId, cookieState, codeVerifier] = decoded.split(":");
  if (!cookieState || !safeEqual(cookieState, state) || Number(cookieUserId) !== Number(access.user_id)) {
    return redirectWithCleanup("invalid_auth_state");
  }

  try {
    await completeGoogleOAuth({ code, userId: Number(access.user_id), codeVerifier: codeVerifier || null });
    return redirectWithCleanup("connected");
  } catch (error) {
    console.error("calendar/google/callback", error);
    return redirectWithCleanup("connect_failed");
  }
}
