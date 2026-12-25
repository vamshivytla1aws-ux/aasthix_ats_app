import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { buildGoogleConnectUrl } from "@/lib/services/googleCalendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function POST() {
  const gate = await requirePermission("settings.manage");
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: NO_STORE_HEADERS });
  const access = gate.access;

  const state = crypto.randomUUID();
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const authUrl = buildGoogleConnectUrl(state, codeChallenge);

  const response = NextResponse.json({ authUrl }, { headers: NO_STORE_HEADERS });
  response.cookies.set("google_calendar_oauth_state", `${access.user_id}:${state}:${codeVerifier}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 10 * 60,
    path: "/",
  });
  return response;
}
