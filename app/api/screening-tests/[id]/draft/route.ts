import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { parsePositiveInt } from "@/lib/security";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_DRAFT_KEYS = 25;
const MAX_ANSWER_CHARS = 8_000;

/** Autosave draft (same device_id + token). Does not count as submission. */
export async function PUT(request: Request, { params }: { params: { id: string } }) {
  const ip = getClientIp(request);
  const rl = checkSlidingRateLimit(`screening:draft:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many save attempts. Please slow down." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  try {
    const testId = parsePositiveInt(params.id);
    if (!testId) {
      return NextResponse.json({ error: "Invalid test id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const token = String(body.token || "").trim();
    const deviceId = String(body.device_id || "").trim();
    const answers = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? body.answers : {};

    if (!token || token.length > 200) {
      return NextResponse.json({ error: "Token is required" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (!deviceId || deviceId.length < 8 || deviceId.length > 128) {
      return NextResponse.json({ error: "Invalid device_id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const testRes = await query(
      `
      SELECT st.id, st.status, st.expires_at
      FROM screening_tests st
      WHERE st.id = $1 AND st.access_token = $2
      LIMIT 1
      `,
      [testId, token],
    );
    if (testRes.rowCount === 0) {
      return NextResponse.json({ error: "Test not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const row = testRes.rows[0] as Record<string, unknown>;
    if (row.status !== "pending") {
      return NextResponse.json({ error: "Draft save is only allowed before submit." }, { status: 409, headers: NO_STORE_HEADERS });
    }
    if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
      await query(
        `UPDATE screening_tests SET status = 'expired', updated_at = NOW() WHERE id = $1 AND status = 'pending'`,
        [testId],
      );
      return NextResponse.json({ error: "Test expired" }, { status: 410, headers: NO_STORE_HEADERS });
    }

    const sanitized: Record<string, string> = {};
    let keyCount = 0;
    for (const [k, v] of Object.entries(answers as Record<string, unknown>)) {
      if (!/^\d+$/.test(k)) continue;
      if (keyCount >= MAX_DRAFT_KEYS) break;
      sanitized[k] = String(v ?? "").slice(0, MAX_ANSWER_CHARS);
      keyCount += 1;
    }

    await query(
      `
      INSERT INTO screening_test_drafts (test_id, device_id, answers_json, updated_at)
      VALUES ($1, $2, $3::jsonb, NOW())
      ON CONFLICT (test_id, device_id)
      DO UPDATE SET answers_json = EXCLUDED.answers_json, updated_at = NOW()
      `,
      [testId, deviceId, JSON.stringify(sanitized)],
    );

    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === "42P01") {
      return NextResponse.json({ error: "Draft support is unavailable." }, { status: 503, headers: NO_STORE_HEADERS });
    }
    console.error("Error saving screening draft", error);
    return NextResponse.json({ error: "Failed to save draft" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
