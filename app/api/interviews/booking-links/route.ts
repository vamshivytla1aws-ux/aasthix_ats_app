import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { generateOpaqueToken, hashOpaqueToken } from "@/lib/portalToken";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requirePermission("interviews.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const appId = Number(new URL(request.url).searchParams.get("application_id") || 0);
  if (!Number.isInteger(appId) || appId <= 0) {
    return NextResponse.json({ error: "application_id is required." }, { status: 400 });
  }
  const hasTeam = await hasJobTeamTable();
  try {
    const res = await query(
      `SELECT l.id, l.application_id, l.duration_minutes, l.slot_options, l.booked_slot_at, l.status, l.expires_at, l.created_at
       FROM interview_booking_links l
       JOIN applications a ON a.id = l.application_id
       WHERE l.application_id = $1 AND ${applicationAccessPredicate("a", "$2", hasTeam)}
       ORDER BY l.created_at DESC`,
      [appId, auth.access.user_id],
    );
    return NextResponse.json({ links: res.rows || [] }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: any) {
    if (err?.code === "42P01") return NextResponse.json({ links: [] });
    console.error("GET /api/interviews/booking-links", err);
    return NextResponse.json({ error: "Failed to load booking links." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await request.json().catch(() => null)) as {
    application_id?: number;
    duration_minutes?: number;
    slots?: string[];
    expires_days?: number;
  } | null;
  const appId = Number(body?.application_id || 0);
  const rawSlots = Array.isArray(body?.slots) ? body.slots : [];
  const validSlots = rawSlots
    .map((s) => {
      const dt = new Date(String(s));
      return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
    })
    .filter((x): x is string => Boolean(x))
    .slice(0, 12);

  if (!Number.isInteger(appId) || appId <= 0 || validSlots.length === 0) {
    return NextResponse.json({ error: "application_id and at least one valid slot are required." }, { status: 400 });
  }

  const hasTeam = await hasJobTeamTable();
  const canAccess = await query(
    `SELECT 1 FROM applications a WHERE a.id = $1 AND ${applicationAccessPredicate("a", "$2", hasTeam)} LIMIT 1`,
    [appId, auth.access.user_id],
  );
  if (!canAccess.rowCount) {
    return NextResponse.json({ error: "Application not found or access denied." }, { status: 404 });
  }

  const duration = Math.min(240, Math.max(15, Number(body?.duration_minutes || 45)));
  const days = Math.min(30, Math.max(1, Number(body?.expires_days || 7)));
  const rawToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(rawToken);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

  try {
    const ins = await query(
      `INSERT INTO interview_booking_links
         (application_id, token_hash, duration_minutes, slot_options, status, created_by_user_id, expires_at)
       VALUES ($1, $2, $3, $4::jsonb, 'open', $5, $6::timestamptz)
       RETURNING id, duration_minutes, slot_options, status, expires_at`,
      [appId, tokenHash, duration, JSON.stringify(validSlots), auth.access.user_id, expiresAt],
    );
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "interviews.booking_link.created",
      metadata: { application_id: appId, link_id: ins.rows[0]?.id, slots: validSlots.length },
    });
    return NextResponse.json(
      { link: ins.rows[0], token: rawToken, path: `/schedule/${rawToken}` },
      { status: 201, headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    console.error("POST /api/interviews/booking-links", err);
    return NextResponse.json({ error: "Failed to create booking link." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const linkId = Number(new URL(request.url).searchParams.get("id") || 0);
  if (!Number.isInteger(linkId) || linkId <= 0) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  await query(`UPDATE interview_booking_links SET status = 'cancelled' WHERE id = $1 AND status = 'open'`, [linkId]);
  return NextResponse.json({ ok: true });
}
