import { NextResponse } from "next/server";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await query("SELECT 1");
  } catch {
    return NextResponse.json({ ok: false, service: "ats-app" }, { status: 503 });
  }
  return NextResponse.json(
    {
      ok: true,
      service: "ats-app",
      env: process.env.NODE_ENV || "development",
      version: process.env.npm_package_version || "0.0.0",
      timestamp: new Date().toISOString(),
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
