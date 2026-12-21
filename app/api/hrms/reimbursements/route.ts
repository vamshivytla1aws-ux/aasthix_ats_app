import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isApprover(access: { role: string; permissions: Record<string, boolean> }) {
  const role = String(access.role || "").toLowerCase();
  return (
    role === "admin" ||
    role === "workspace_owner" ||
    access.permissions["salary.manage"] === true ||
    access.permissions["payroll.run"] === true
  );
}

export async function GET() {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const canApprove = isApprover(access);
  try {
    const res = await query(
      `SELECT r.*, u.full_name AS employee_name, u.email AS employee_email
       FROM hrms_reimbursements r
       JOIN users u ON u.id = r.employee_id
       ${canApprove ? "" : "WHERE r.employee_id = $1"}
       ORDER BY r.created_at DESC, r.id DESC`,
      canApprove ? [] : [access.user_id],
    );
    return NextResponse.json(
      { claims: res.rows || [], can_approve: canApprove },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err: any) {
    if (err?.code === "42P01") return NextResponse.json({ claims: [], can_approve: canApprove, migration_required: true });
    console.error("GET /api/hrms/reimbursements", err);
    return NextResponse.json({ error: "Failed to load claims." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as {
    kind?: string;
    category?: string;
    title?: string;
    amount_inr?: number;
    incurred_date?: string;
    repayment_months?: number | null;
  } | null;

  const kind = ["reimbursement", "arrear", "loan"].includes(String(body?.kind || ""))
    ? String(body?.kind)
    : "reimbursement";
  const title = String(body?.title || "").trim().slice(0, 160);
  const amount = Number(body?.amount_inr);
  if (!title || !Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "Title and positive amount are required." }, { status: 400 });
  }
  const repayment =
    kind === "loan" && body?.repayment_months
      ? Math.min(60, Math.max(1, Number(body.repayment_months)))
      : null;

  try {
    const ins = await query(
      `INSERT INTO hrms_reimbursements
         (employee_id, kind, category, title, amount_inr, incurred_date, status, repayment_months)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), 'pending', $7)
       RETURNING *`,
      [
        access.user_id,
        kind,
        String(body?.category || "general").trim().slice(0, 60),
        title,
        amount,
        body?.incurred_date || null,
        repayment,
      ],
    );
    await writeAuditLog({
      actorUserId: access.user_id,
      action: "hrms.reimbursement.created",
      metadata: { claim_id: ins.rows[0]?.id, kind, amount_inr: amount },
    });
    return NextResponse.json({ claim: ins.rows[0] }, { status: 201 });
  } catch (err) {
    console.error("POST /api/hrms/reimbursements", err);
    return NextResponse.json({ error: "Failed to submit claim." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isApprover(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = (await request.json().catch(() => null)) as {
    id?: number;
    status?: string;
    decision_note?: string;
  } | null;
  const id = Number(body?.id || 0);
  const status = String(body?.status || "").toLowerCase();
  if (!Number.isInteger(id) || id <= 0 || !["approved", "rejected", "paid"].includes(status)) {
    return NextResponse.json({ error: "Valid id and status (approved/rejected/paid) are required." }, { status: 400 });
  }

  const upd = await query(
    `UPDATE hrms_reimbursements
     SET status = $2,
         decision_note = COALESCE($3, decision_note),
         decided_by_user_id = $4,
         decided_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id, status, body?.decision_note?.trim() || null, access.user_id],
  );
  if (!upd.rowCount) return NextResponse.json({ error: "Claim not found." }, { status: 404 });
  await writeAuditLog({
    actorUserId: access.user_id,
    action: "hrms.reimbursement.decided",
    metadata: { claim_id: id, status },
  });
  return NextResponse.json({ claim: upd.rows[0] });
}

export async function DELETE(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = Number(new URL(request.url).searchParams.get("id") || 0);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const canApprove = isApprover(access);
  const del = await query(
    canApprove
      ? `DELETE FROM hrms_reimbursements WHERE id = $1 AND status IN ('pending', 'rejected') RETURNING id`
      : `DELETE FROM hrms_reimbursements WHERE id = $1 AND employee_id = $2 AND status = 'pending' RETURNING id`,
    canApprove ? [id] : [id, access.user_id],
  );
  if (!del.rowCount) return NextResponse.json({ error: "Claim cannot be deleted." }, { status: 404 });
  return NextResponse.json({ ok: true });
}
