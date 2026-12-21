import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function canSeeAllClients(access: { role: string; access_scope: string }) {
  const role = String(access.role || "").toLowerCase();
  return role === "workspace_owner" || role === "admin" || access.access_scope === "all";
}

async function ensureClientAccess(clientId: number, access: { user_id: number; role: string; access_scope: string }) {
  const seeAll = canSeeAllClients(access);
  const res = await query(
    `SELECT id FROM vendors WHERE id = $1 ${seeAll ? "" : "AND created_by_user_id = $2"} LIMIT 1`,
    seeAll ? [clientId] : [clientId, access.user_id],
  );
  return Boolean(res.rowCount);
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });
  if (!(await ensureClientAccess(clientId, auth.access))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  try {
    const res = await query(
      `SELECT pf.*, j.title AS job_title, c.full_name AS candidate_name
       FROM placement_fees pf
       LEFT JOIN jobs j ON j.id = pf.job_id
       LEFT JOIN candidates c ON c.id = pf.candidate_id
       WHERE pf.client_id = $1
       ORDER BY pf.created_at DESC`,
      [clientId],
    );
    return NextResponse.json({ fees: res.rows || [] }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: any) {
    if (err?.code === "42P01") return NextResponse.json({ fees: [], migration_required: true });
    console.error("GET /api/clients/[id]/placements", err);
    return NextResponse.json({ error: "Failed to load placement fees." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });
  if (!(await ensureClientAccess(clientId, auth.access))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const body = (await request.json().catch(() => null)) as {
    job_id?: number | null;
    candidate_id?: number | null;
    application_id?: number | null;
    invoice_number?: string;
    amount_inr?: number;
    due_date?: string | null;
    notes?: string;
  } | null;
  const amount = Number(body?.amount_inr);
  if (!Number.isFinite(amount) || amount < 0) {
    return NextResponse.json({ error: "Enter a valid fee amount." }, { status: 400 });
  }
  try {
    const ins = await query(
      `INSERT INTO placement_fees
         (client_id, job_id, candidate_id, application_id, invoice_number, amount_inr, due_date, notes, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9)
       RETURNING *`,
      [
        clientId,
        body?.job_id ? Number(body.job_id) : null,
        body?.candidate_id ? Number(body.candidate_id) : null,
        body?.application_id ? Number(body.application_id) : null,
        body?.invoice_number?.trim() || null,
        amount,
        body?.due_date || null,
        body?.notes?.trim() || null,
        auth.access.user_id,
      ],
    );
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "client.placement_fee.created",
      metadata: { client_id: clientId, fee_id: ins.rows[0]?.id, amount_inr: amount },
    });
    return NextResponse.json({ fee: ins.rows[0] }, { status: 201 });
  } catch (err) {
    console.error("POST /api/clients/[id]/placements", err);
    return NextResponse.json({ error: "Failed to save placement fee." }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  if (!clientId) return NextResponse.json({ error: "Invalid client id" }, { status: 400 });
  if (!(await ensureClientAccess(clientId, auth.access))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const body = (await request.json().catch(() => null)) as { fee_id?: number; status?: string; invoice_number?: string } | null;
  const feeId = parsePositiveInt(String(body?.fee_id || ""));
  const status = String(body?.status || "").toLowerCase();
  if (!feeId || !["draft", "invoiced", "paid", "cancelled"].includes(status)) {
    return NextResponse.json({ error: "Valid fee_id and status are required." }, { status: 400 });
  }
  const upd = await query(
    `UPDATE placement_fees
     SET status = $3,
         invoice_number = COALESCE(NULLIF($4, ''), invoice_number),
         paid_at = CASE WHEN $3 = 'paid' THEN COALESCE(paid_at, NOW()) ELSE paid_at END,
         updated_at = NOW()
     WHERE id = $1 AND client_id = $2
     RETURNING *`,
    [feeId, clientId, status, body?.invoice_number?.trim() || ""],
  );
  if (!upd.rowCount) return NextResponse.json({ error: "Fee record not found." }, { status: 404 });
  return NextResponse.json({ fee: upd.rows[0] });
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  const feeId = parsePositiveInt(new URL(request.url).searchParams.get("fee_id") || "");
  if (!clientId || !feeId) return NextResponse.json({ error: "Invalid client or fee id" }, { status: 400 });
  if (!(await ensureClientAccess(clientId, auth.access))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await query(`DELETE FROM placement_fees WHERE id = $1 AND client_id = $2`, [feeId, clientId]);
  return NextResponse.json({ ok: true });
}
