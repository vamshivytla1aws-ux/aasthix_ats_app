import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { query } from "@/lib/db";
import { generateNewPat } from "@/lib/pat";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_TOKENS_PER_USER = 10;

export async function GET() {
  const auth = await requirePermission("settings.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  try {
    const res = await query(
      `SELECT id, name, expires_at, last_used_at, created_at
       FROM personal_access_tokens
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [auth.access.user_id],
    );
    return NextResponse.json({ tokens: res.rows }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "Failed to list tokens" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  const rl = checkSlidingRateLimit(`pat:create:${auth.access.user_id}`, 10, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many token creation requests. Please wait a minute." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { name?: unknown };
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 80) : "";
    if (!name) return NextResponse.json({ error: "Token name required" }, { status: 400, headers: NO_STORE_HEADERS });

    const countRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM personal_access_tokens WHERE user_id = $1 AND expires_at > NOW()`,
      [auth.access.user_id],
    );
    if (Number(countRes.rows[0]?.cnt || 0) >= MAX_TOKENS_PER_USER) {
      return NextResponse.json(
        { error: `Maximum of ${MAX_TOKENS_PER_USER} active tokens reached. Revoke an unused token first.` },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 90);
    const { token, token_hash } = generateNewPat();

    const res = await query(
      `INSERT INTO personal_access_tokens (user_id, name, token_hash, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())
       RETURNING id, name, expires_at, created_at`,
      [auth.access.user_id, name, token_hash, expiresAt.toISOString()],
    );

    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "developer.pat.created",
      metadata: { token_id: res.rows[0]?.id, name },
    }).catch(() => {});

    return NextResponse.json(
      { token: res.rows[0], secret: token },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ error: "Failed to create token" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function DELETE(request: Request) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  try {
    const id = parsePositiveInt(new URL(request.url).searchParams.get("id"));
    if (!id) return NextResponse.json({ error: "Valid token ID required" }, { status: 400, headers: NO_STORE_HEADERS });

    const del = await query(
      `DELETE FROM personal_access_tokens WHERE id = $1 AND user_id = $2 RETURNING id`,
      [id, auth.access.user_id],
    );
    if (!del.rowCount) {
      return NextResponse.json({ error: "Token not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "developer.pat.revoked",
      metadata: { token_id: id },
    }).catch(() => {});

    return NextResponse.json({ deleted: true }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "Failed to delete token" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
