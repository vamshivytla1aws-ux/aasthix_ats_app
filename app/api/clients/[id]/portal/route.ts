import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { generateOpaqueToken, hashOpaqueToken } from "@/lib/portalToken";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { canEditClient } from "@/lib/clients/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function loadClientOwner(clientId: number) {
  const res = await query(`SELECT id, name, created_by_user_id FROM vendors WHERE id = $1 LIMIT 1`, [clientId]);
  return (res.rows[0] as { id: number; name: string; created_by_user_id: number | null } | undefined) || null;
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });
  if (!(await loadClientOwner(clientId))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  try {
    const [invites, feedback] = await Promise.all([
      query(
        `SELECT id, label, expires_at, revoked_at, created_at
         FROM client_portal_invites
         WHERE client_id = $1
         ORDER BY created_at DESC`,
        [clientId]
      ),
      query(
        `SELECT f.id, f.application_id, f.decision, f.comment, f.reviewer_name, f.updated_at,
                c.full_name AS candidate_name, j.title AS job_title
         FROM client_portal_feedback f
         JOIN client_portal_invites i ON i.id = f.invite_id
         JOIN applications a ON a.id = f.application_id
         JOIN candidates c ON c.id = a.candidate_id
         JOIN jobs j ON j.id = a.job_id
         WHERE i.client_id = $1
         ORDER BY f.updated_at DESC
         LIMIT 50`,
        [clientId]
      ),
    ]);
    return NextResponse.json(
      { invites: invites.rows || [], feedback: feedback.rows || [] },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err: any) {
    if (err?.code === "42P01") return NextResponse.json({ invites: [], feedback: [], migration_required: true });
    console.error("GET /api/clients/[id]/portal", err);
    return NextResponse.json({ error: "Failed to load portal invites." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });
  const client = await loadClientOwner(clientId);
  if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canEditClient(client.created_by_user_id, auth.access)) {
    return NextResponse.json({ error: "Forbidden: you can only manage portal invites for clients you own." }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { label?: string; expires_days?: number } | null;
  const label = (String(body?.label || "Hiring Manager Review").trim() || "Hiring Manager Review").slice(0, 120);
  const rawDays = Number(body?.expires_days);
  const days = Number.isFinite(rawDays) && rawDays >= 1 ? Math.min(90, Math.trunc(rawDays)) : 14;
  const rawToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(rawToken);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

  try {
    const ins = await query(
      `INSERT INTO client_portal_invites (client_id, label, token_hash, created_by_user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5::timestamptz)
       RETURNING id, label, expires_at, created_at`,
      [clientId, label, tokenHash, auth.access.user_id, expiresAt]
    );
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "client.portal_invite.created",
      metadata: { client_id: clientId, invite_id: ins.rows[0]?.id, expires_days: days },
    });
    return NextResponse.json(
      { invite: ins.rows[0], token: rawToken, path: `/client-portal/${rawToken}` },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err: any) {
    if (err?.code === "42P01") {
      return NextResponse.json({ error: "Run migration 0122_phase4b_core.sql first." }, { status: 503 });
    }
    console.error("POST /api/clients/[id]/portal", err);
    return NextResponse.json({ error: "Failed to create portal invite." }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  const inviteId = parsePositiveInt(new URL(request.url).searchParams.get("invite_id") || "");
  if (!clientId || !inviteId) return NextResponse.json({ error: "Invalid client or invite id" }, { status: 400 });
  const client = await loadClientOwner(clientId);
  if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canEditClient(client.created_by_user_id, auth.access)) {
    return NextResponse.json({ error: "Forbidden: you can only manage portal invites for clients you own." }, { status: 403 });
  }

  const upd = await query(
    `UPDATE client_portal_invites
     SET revoked_at = COALESCE(revoked_at, NOW())
     WHERE id = $1 AND client_id = $2
     RETURNING id, revoked_at`,
    [inviteId, clientId]
  );
  if (!upd.rowCount) return NextResponse.json({ error: "Portal invite not found." }, { status: 404 });

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "client.portal_invite.revoked",
    metadata: { client_id: clientId, invite_id: inviteId },
  });
  return NextResponse.json({ ok: true });
}
