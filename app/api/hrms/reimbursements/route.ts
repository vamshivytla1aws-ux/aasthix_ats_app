import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { createHrmsNotification, notifyHrmsApprovers } from "@/lib/hrms/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isApprover(access: { role: string; permissions: Record<string, boolean> }) {
  const role = String(access.role || "").toLowerCase();
  return (
    role === "admin" ||
    role === "workspace_owner" ||
    access.permissions["salary.manage"] === true ||
    access.permissions["payroll.approve"] === true
  );
}

const VALID_TRANSITIONS: Record<string, string[]> = {
  pending: ["approved", "rejected"],
  approved: ["paid"],
};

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
      { claims: res.rows || [], can_approve: canApprove, current_user_id: access.user_id },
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
  const amount = Math.round(Number(body?.amount_inr) * 100) / 100;
  if (!title || !Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
    return NextResponse.json({ error: "Title and valid amount (₹1 – ₹1,00,00,000) are required." }, { status: 400 });
  }
  const repayment =
    kind === "loan" && body?.repayment_months != null && body?.repayment_months !== ("" as unknown)
      ? Math.trunc(Number(body.repayment_months))
      : null;
  if (kind === "loan" && repayment !== null && (!Number.isInteger(repayment) || repayment < 1 || repayment > 60)) {
    return NextResponse.json({ error: "Repayment months must be an integer between 1 and 60." }, { status: 400 });
  }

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
    await notifyHrmsApprovers({
      category: "reimbursement",
      title: `New ${kind} claim submitted`,
      body: `${title} — ₹${amount.toLocaleString("en-IN")}`,
      href: "/hrms/approvals",
      excludeUserId: access.user_id,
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

  try {
    const existingRes = await query(`SELECT id, employee_id, status, title FROM hrms_reimbursements WHERE id = $1 LIMIT 1`, [id]);
    const existing = existingRes.rows[0] as { id: number; employee_id: number; status: string; title: string } | undefined;
    if (!existing) return NextResponse.json({ error: "Claim not found." }, { status: 404 });
    if (Number(existing.employee_id) === access.user_id) {
      return NextResponse.json({ error: "You cannot approve, reject, or mark paid your own claim." }, { status: 403 });
    }
    const allowedNext = VALID_TRANSITIONS[String(existing.status)] || [];
    if (!allowedNext.includes(status)) {
      return NextResponse.json(
        { error: `Invalid transition from '${existing.status}' to '${status}'.` },
        { status: 409 },
      );
    }

    const upd = await query(
      `UPDATE hrms_reimbursements
       SET status = $2,
           decision_note = COALESCE($3, decision_note),
           decided_by_user_id = $4,
           decided_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND status = $5
       RETURNING *`,
      [id, status, body?.decision_note?.trim() || null, access.user_id, existing.status],
    );
    if (!upd.rowCount) return NextResponse.json({ error: "Claim status changed concurrently. Refresh and retry." }, { status: 409 });
    await writeAuditLog({
      actorUserId: access.user_id,
      action: "hrms.reimbursement.decided",
      metadata: { claim_id: id, from: existing.status, status },
    });
    await createHrmsNotification({
      userId: Number(existing.employee_id),
      category: "reimbursement",
      title: `Claim ${status}`,
      body: `Your claim "${existing.title}" was marked ${status}.`,
      href: "/hrms/reimbursements",
    });
    return NextResponse.json({ claim: upd.rows[0] });
  } catch (err) {
    console.error("PATCH /api/hrms/reimbursements", err);
    return NextResponse.json({ error: "Failed to update claim." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = Number(new URL(request.url).searchParams.get("id") || 0);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  try {
    const canApprove = isApprover(access);
    const del = await query(
      canApprove
        ? `DELETE FROM hrms_reimbursements WHERE id = $1 AND status IN ('pending', 'rejected') RETURNING id, employee_id`
        : `DELETE FROM hrms_reimbursements WHERE id = $1 AND employee_id = $2 AND status = 'pending' RETURNING id, employee_id`,
      canApprove ? [id] : [id, access.user_id],
    );
    if (!del.rowCount) return NextResponse.json({ error: "Claim cannot be deleted." }, { status: 404 });
    await writeAuditLog({
      actorUserId: access.user_id,
      action: "hrms.reimbursement.deleted",
      metadata: { claim_id: id, employee_id: Number(del.rows[0].employee_id) },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/hrms/reimbursements", err);
    return NextResponse.json({ error: "Failed to delete claim." }, { status: 500 });
  }
}
