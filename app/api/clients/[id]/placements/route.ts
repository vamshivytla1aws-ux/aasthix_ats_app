import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { candidateAccessPredicate, jobAccessPredicate } from "@/lib/dataScope";
import { applicationAccessPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { canEditClient } from "@/lib/clients/access";
import { PLACEMENT_FEE_MAX_INR, validateIsoDate } from "@/lib/clients/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function loadClientOwner(clientId: number) {
  const res = await query(`SELECT id, created_by_user_id FROM vendors WHERE id = $1 LIMIT 1`, [clientId]);
  return (res.rows[0] as { id: number; created_by_user_id: number | null } | undefined) || null;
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
    const res = await query(
      `SELECT pf.*, j.title AS job_title, c.full_name AS candidate_name
       FROM placement_fees pf
       LEFT JOIN jobs j ON j.id = pf.job_id
       LEFT JOIN candidates c ON c.id = pf.candidate_id
       WHERE pf.client_id = $1
       ORDER BY pf.created_at DESC, pf.id DESC`,
      [clientId]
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
  const client = await loadClientOwner(clientId);
  if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canEditClient(client.created_by_user_id, auth.access)) {
    return NextResponse.json({ error: "Forbidden: you can only manage fees for clients you own." }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as {
    job_id?: number | string | null;
    candidate_id?: number | string | null;
    application_id?: number | string | null;
    invoice_number?: string | null;
    amount_inr?: number | string;
    due_date?: string | null;
    notes?: string | null;
  } | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const amount = Number(body.amount_inr);
  if (!Number.isFinite(amount) || amount < 0 || amount > PLACEMENT_FEE_MAX_INR) {
    return NextResponse.json(
      { error: `Enter a valid fee amount between 0 and ${PLACEMENT_FEE_MAX_INR.toLocaleString("en-IN")}.` },
      { status: 400 }
    );
  }

  let dueDate: string | null = null;
  if (body.due_date !== undefined && body.due_date !== null && String(body.due_date).trim() !== "") {
    dueDate = validateIsoDate(body.due_date);
    if (!dueDate) return NextResponse.json({ error: "due_date must be a valid YYYY-MM-DD date." }, { status: 400 });
  }

  let jobId: number | null = null;
  if (body.job_id !== undefined && body.job_id !== null && String(body.job_id).trim() !== "") {
    jobId = parsePositiveInt(body.job_id);
    if (!jobId) return NextResponse.json({ error: "Invalid job_id." }, { status: 400 });
    const jobRes = await query(
      `SELECT id FROM jobs j WHERE j.id = $1 AND j.vendor_id = $2 AND ${jobAccessPredicate("j", "$3")} LIMIT 1`,
      [jobId, clientId, auth.access.user_id]
    );
    if (!jobRes.rowCount) {
      return NextResponse.json({ error: "Linked job not found for this client." }, { status: 400 });
    }
  }

  let candidateId: number | null = null;
  if (body.candidate_id !== undefined && body.candidate_id !== null && String(body.candidate_id).trim() !== "") {
    candidateId = parsePositiveInt(body.candidate_id);
    if (!candidateId) return NextResponse.json({ error: "Invalid candidate_id." }, { status: 400 });
    const candRes = await query(
      `SELECT id FROM candidates c WHERE c.id = $1 AND ${candidateAccessPredicate("c", "$2")} LIMIT 1`,
      [candidateId, auth.access.user_id]
    );
    if (!candRes.rowCount) {
      return NextResponse.json({ error: "Linked candidate not found or inaccessible." }, { status: 400 });
    }
  }

  let applicationId: number | null = null;
  if (body.application_id !== undefined && body.application_id !== null && String(body.application_id).trim() !== "") {
    applicationId = parsePositiveInt(body.application_id);
    if (!applicationId) return NextResponse.json({ error: "Invalid application_id." }, { status: 400 });
    const hasTeam = await hasJobTeamTable();
    const appRes = await query(
      `SELECT a.id, a.job_id, a.candidate_id
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE a.id = $1 AND j.vendor_id = $2 AND ${applicationAccessPredicate("a", "$3", hasTeam)}
       LIMIT 1`,
      [applicationId, clientId, auth.access.user_id]
    );
    const app = appRes.rows[0] as { id: number; job_id: number; candidate_id: number } | undefined;
    if (!app) {
      return NextResponse.json({ error: "Linked application not found for this client." }, { status: 400 });
    }
    if (jobId !== null && Number(app.job_id) !== jobId) {
      return NextResponse.json({ error: "application_id does not belong to the specified job_id." }, { status: 400 });
    }
    if (candidateId !== null && Number(app.candidate_id) !== candidateId) {
      return NextResponse.json({ error: "application_id does not belong to the specified candidate_id." }, { status: 400 });
    }
    if (jobId === null) jobId = Number(app.job_id);
    if (candidateId === null) candidateId = Number(app.candidate_id);
  }

  const invoiceNumber = body.invoice_number ? String(body.invoice_number).trim().slice(0, 100) || null : null;
  const notes = body.notes ? String(body.notes).trim().slice(0, 2000) || null : null;

  try {
    const ins = await query(
      `INSERT INTO placement_fees
         (client_id, job_id, candidate_id, application_id, invoice_number, amount_inr, due_date, notes, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9)
       RETURNING *`,
      [clientId, jobId, candidateId, applicationId, invoiceNumber, amount, dueDate, notes, auth.access.user_id]
    );
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "client.placement_fee.created",
      metadata: { client_id: clientId, fee_id: ins.rows[0]?.id, amount_inr: amount, job_id: jobId, candidate_id: candidateId },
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
  const client = await loadClientOwner(clientId);
  if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canEditClient(client.created_by_user_id, auth.access)) {
    return NextResponse.json({ error: "Forbidden: you can only manage fees for clients you own." }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as {
    fee_id?: number | string;
    status?: string;
    invoice_number?: string | null;
    notes?: string | null;
  } | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const feeId = parsePositiveInt(body.fee_id);
  const status = String(body.status || "").trim().toLowerCase();
  if (!feeId || !["draft", "invoiced", "paid", "cancelled"].includes(status)) {
    return NextResponse.json({ error: "Valid fee_id and status are required." }, { status: 400 });
  }

  const hasInvoiceNumber = "invoice_number" in body;
  const invoiceNumber = hasInvoiceNumber
    ? (body.invoice_number ? String(body.invoice_number).trim().slice(0, 100) || null : null)
    : null;
  const hasNotes = "notes" in body;
  const notes = hasNotes
    ? (body.notes ? String(body.notes).trim().slice(0, 2000) || null : null)
    : null;

  const upd = await query(
    `UPDATE placement_fees
     SET status = $3,
         invoice_number = CASE WHEN $4::boolean THEN $5 ELSE invoice_number END,
         notes = CASE WHEN $6::boolean THEN $7 ELSE notes END,
         paid_at = CASE WHEN $3 = 'paid' THEN COALESCE(paid_at, NOW()) ELSE paid_at END,
         updated_at = NOW()
     WHERE id = $1 AND client_id = $2
     RETURNING *`,
    [feeId, clientId, status, hasInvoiceNumber, invoiceNumber, hasNotes, notes]
  );
  if (!upd.rowCount) return NextResponse.json({ error: "Fee record not found." }, { status: 404 });

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "client.placement_fee.updated",
    metadata: { client_id: clientId, fee_id: feeId, status, invoice_number: upd.rows[0]?.invoice_number ?? null },
  });
  return NextResponse.json({ fee: upd.rows[0] });
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("vendors.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const clientId = parsePositiveInt(params.id);
  const feeId = parsePositiveInt(new URL(request.url).searchParams.get("fee_id") || "");
  if (!clientId || !feeId) return NextResponse.json({ error: "Invalid client or fee id" }, { status: 400 });
  const client = await loadClientOwner(clientId);
  if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canEditClient(client.created_by_user_id, auth.access)) {
    return NextResponse.json({ error: "Forbidden: you can only manage fees for clients you own." }, { status: 403 });
  }

  const del = await query(
    `DELETE FROM placement_fees WHERE id = $1 AND client_id = $2 RETURNING id, amount_inr, status`,
    [feeId, clientId]
  );
  if (!del.rowCount) return NextResponse.json({ error: "Fee record not found." }, { status: 404 });

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "client.placement_fee.deleted",
    metadata: {
      client_id: clientId,
      fee_id: feeId,
      amount_inr: Number(del.rows[0]?.amount_inr || 0),
      status: del.rows[0]?.status ?? null,
    },
  });
  return NextResponse.json({ ok: true });
}
