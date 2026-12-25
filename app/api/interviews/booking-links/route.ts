import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { applicationAccessPredicate, applicationEditPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { generateOpaqueToken, hashOpaqueToken } from "@/lib/portalToken";
import { writeAuditLog } from "@/lib/auditLog";
import { parsePositiveInt } from "@/lib/security";
import { getPublicBaseUrl } from "@/lib/publicUrl";
import { sendCandidateWhatsAppTemplate } from "@/lib/whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const auth = await requirePermission("interviews.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  const appId = parsePositiveInt(new URL(request.url).searchParams.get("application_id"));
  if (!appId) {
    return NextResponse.json({ error: "application_id is required." }, { status: 400, headers: NO_STORE_HEADERS });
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
    return NextResponse.json({ links: res.rows || [] }, { headers: NO_STORE_HEADERS });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") {
      return NextResponse.json({ links: [] }, { headers: NO_STORE_HEADERS });
    }
    console.error("GET /api/interviews/booking-links", err);
    return NextResponse.json({ error: "Failed to load booking links." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  const body = (await request.json().catch(() => null)) as {
    application_id?: unknown;
    duration_minutes?: unknown;
    slots?: unknown;
    expires_days?: unknown;
    send_whatsapp?: unknown;
  } | null;
  const appId = parsePositiveInt(body?.application_id);
  const rawSlots = Array.isArray(body?.slots) ? body.slots : [];
  const nowMs = Date.now();
  const validSlots = Array.from(
    new Set(
      rawSlots
        .map((s) => {
          const dt = new Date(String(s));
          if (Number.isNaN(dt.getTime()) || dt.getTime() <= nowMs) return null;
          return dt.toISOString();
        })
        .filter((x): x is string => Boolean(x))
    )
  )
    .sort()
    .slice(0, 12);

  if (!appId || validSlots.length === 0) {
    return NextResponse.json(
      { error: "application_id and at least one valid future slot are required." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const hasTeam = await hasJobTeamTable();
  const canEdit = await query(
    `SELECT 1 FROM applications a WHERE a.id = $1 AND ${applicationEditPredicate("a", "$2", hasTeam)} LIMIT 1`,
    [appId, auth.access.user_id],
  );
  if (!canEdit.rowCount) {
    return NextResponse.json({ error: "Application not found or access denied." }, { status: 404, headers: NO_STORE_HEADERS });
  }

  const rawDuration = Number(body?.duration_minutes);
  const duration = Number.isFinite(rawDuration) ? Math.min(240, Math.max(15, Math.round(rawDuration))) : 45;
  const rawDays = Number(body?.expires_days);
  const days = Number.isFinite(rawDays) ? Math.min(30, Math.max(1, Math.round(rawDays))) : 7;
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
    const publicPath = `/schedule/${rawToken}`;
    let whatsapp: { attempted: boolean; sent: boolean; error?: string } = { attempted: false, sent: false };
    if (body?.send_whatsapp === true) {
      whatsapp.attempted = true;
      try {
        const meta = await query(
          `SELECT a.candidate_id, c.full_name, j.title
           FROM applications a
           JOIN candidates c ON c.id = a.candidate_id
           JOIN jobs j ON j.id = a.job_id
           WHERE a.id = $1 LIMIT 1`,
          [appId]
        );
        const row = meta.rows[0] as { candidate_id: number; full_name: string; title: string } | undefined;
        if (row) {
          const fullUrl = `${getPublicBaseUrl().replace(/\/+$/, "")}${publicPath}`;
          const waRes = await sendCandidateWhatsAppTemplate({
            candidateId: Number(row.candidate_id),
            applicationId: appId,
            templateKey: "self_schedule_invite",
            bodyParams: [row.full_name || "Candidate", row.title || "the role", fullUrl],
            actorUserId: auth.access.user_id,
          });
          whatsapp = waRes.ok ? { attempted: true, sent: true } : { attempted: true, sent: false, error: waRes.error };
        }
      } catch (err) {
        whatsapp = { attempted: true, sent: false, error: err instanceof Error ? err.message : "WhatsApp delivery failed" };
      }
    }
    return NextResponse.json(
      { link: ins.rows[0], token: rawToken, path: publicPath, whatsapp },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error("POST /api/interviews/booking-links", err);
    return NextResponse.json({ error: "Failed to create booking link." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function DELETE(request: Request) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  const linkId = parsePositiveInt(new URL(request.url).searchParams.get("id"));
  if (!linkId) return NextResponse.json({ error: "Invalid id" }, { status: 400, headers: NO_STORE_HEADERS });

  const hasTeam = await hasJobTeamTable();
  try {
    const upd = await query(
      `UPDATE interview_booking_links l
       SET status = 'cancelled'
       FROM applications a
       WHERE l.id = $1
         AND a.id = l.application_id
         AND l.status = 'open'
         AND ${applicationEditPredicate("a", "$2", hasTeam)}
       RETURNING l.id, l.application_id`,
      [linkId, auth.access.user_id],
    );
    if (!upd.rowCount) {
      return NextResponse.json({ error: "Open booking link not found or access denied." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "interviews.booking_link.cancelled",
      metadata: { application_id: Number(upd.rows[0].application_id), link_id: linkId },
    });
    return NextResponse.json({ ok: true, id: linkId }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    console.error("DELETE /api/interviews/booking-links", err);
    return NextResponse.json({ error: "Failed to cancel booking link." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
