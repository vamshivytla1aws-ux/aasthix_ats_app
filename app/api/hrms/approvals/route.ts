import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { maskPayslipDetails } from "@/lib/hrms/payslipDetails";
import { createHrmsNotification } from "@/lib/hrms/notifications";
import { isHrmsSelfOnly } from "@/lib/hrms/accessRoles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function safeRows(sql: string, params: unknown[] = []) {
  try {
    const res = await query(sql, params);
    return res.rows as Record<string, unknown>[];
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P01" || code === "42703") return [];
    throw error;
  }
}

function canReviewBankChanges(access: { role: string; permissions: Record<string, boolean> }) {
  const role = String(access.role || "").toLowerCase();
  return role === "admin" || role === "workspace_owner" || access.permissions["salary.manage"] === true;
}

export async function GET() {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (isHrmsSelfOnly(access.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const role = String(access.role || "").toLowerCase();
  const isAll = role === "admin" || role === "workspace_owner" || role === "hr" || access.permissions["employee_directory.view_all"] === true;
  const uid = access.user_id;

  const [leave, wfh, corrections, reimbursements, bankChanges, exits] = await Promise.all([
    safeRows(
      `SELECT r.id, r.user_id, u.full_name AS employee_name, r.leave_type, r.from_date::text, r.to_date::text, r.total_days, r.paid_days, r.lop_days, r.reason, r.created_at
       FROM leave_requests r JOIN users u ON u.id = r.user_id
       WHERE r.status = 'pending' AND r.user_id <> $1 ${isAll ? "" : "AND (r.manager_user_id = $1 OR u.reporting_manager_user_id = $1)"}
       ORDER BY r.created_at ASC LIMIT 100`,
      [uid],
    ),
    safeRows(
      `SELECT w.id, w.user_id, u.full_name AS employee_name, w.from_date::text, w.to_date::text, w.reason, w.created_at
       FROM wfh_requests w JOIN users u ON u.id = w.user_id
       WHERE w.status = 'pending' AND w.user_id <> $1 ${isAll ? "" : "AND (w.manager_user_id = $1 OR u.reporting_manager_user_id = $1)"}
       ORDER BY w.created_at ASC LIMIT 100`,
      [uid],
    ),
    safeRows(
      `SELECT c.id, c.user_id, u.full_name AS employee_name, c.attendance_date::text, c.requested_check_in, c.requested_check_out, c.reason, c.created_at
       FROM attendance_corrections c JOIN users u ON u.id = c.user_id
       WHERE c.status = 'pending' AND c.user_id <> $1 ${isAll ? "" : "AND (c.manager_user_id = $1 OR u.reporting_manager_user_id = $1)"}
       ORDER BY c.created_at ASC LIMIT 100`,
      [uid],
    ),
    canReviewBankChanges(access)
      ? safeRows(
          `SELECT r.id, r.employee_id AS user_id, u.full_name AS employee_name, r.kind, r.category, r.title, r.amount_inr, r.incurred_date::text, r.created_at
           FROM hrms_reimbursements r JOIN users u ON u.id = r.employee_id
           WHERE r.status = 'pending' AND r.employee_id <> $1
           ORDER BY r.created_at ASC LIMIT 100`,
          [uid],
        )
      : Promise.resolve([]),
    canReviewBankChanges(access)
      ? safeRows(
          `SELECT id AS user_id, full_name AS employee_name, email, pending_payslip_details, pending_payslip_details_at
           FROM users
           WHERE pending_payslip_details IS NOT NULL AND id <> $1
           ORDER BY pending_payslip_details_at ASC NULLS LAST LIMIT 100`,
          [uid],
        ).then((rows) =>
          rows.map((r) => ({
            id: Number(r.user_id),
            user_id: Number(r.user_id),
            employee_name: String(r.employee_name || r.email || ""),
            pending_fields: Object.keys((r.pending_payslip_details || {}) as Record<string, unknown>),
            masked_preview: maskPayslipDetails(r.pending_payslip_details),
            submitted_at: r.pending_payslip_details_at,
          })),
        )
      : Promise.resolve([]),
    isAll
      ? safeRows(
          `SELECT e.id, e.user_id, u.full_name AS employee_name, e.resignation_reason, e.notice_start_date::text, e.notice_end_date::text, e.final_settlement_status, e.updated_at
           FROM employee_onboarding_exit e JOIN users u ON u.id = e.user_id
           WHERE e.workflow_type = 'exit' AND e.status = 'in_progress'
           ORDER BY e.updated_at ASC LIMIT 50`,
          [],
        )
      : Promise.resolve([]),
  ]);

  return NextResponse.json(
    {
      counts: {
        leave: leave.length,
        wfh: wfh.length,
        corrections: corrections.length,
        reimbursements: reimbursements.length,
        bank_changes: bankChanges.length,
        exits: exits.length,
        total: leave.length + wfh.length + corrections.length + reimbursements.length + bankChanges.length + exits.length,
      },
      leave,
      wfh,
      corrections,
      reimbursements,
      bank_changes: bankChanges,
      exits,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canReviewBankChanges(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = (await request.json().catch(() => null)) as {
    kind?: "bank_change";
    userId?: number;
    decision?: "approved" | "rejected";
    note?: string;
  } | null;
  const userId = Number(body?.userId || 0);
  if (body?.kind !== "bank_change" || !Number.isInteger(userId) || userId <= 0 || !(body.decision === "approved" || body.decision === "rejected")) {
    return NextResponse.json({ error: "Invalid approval action." }, { status: 400 });
  }
  if (userId === access.user_id) {
    return NextResponse.json({ error: "You cannot approve your own bank/statutory ID change." }, { status: 403 });
  }

  const client = await pool.connect();
  let changedFields: string[] = [];
  try {
    await client.query("BEGIN");
    const res = await client.query(
      `SELECT id, pending_payslip_details, payslip_details FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const row = res.rows[0] as { id: number; pending_payslip_details: Record<string, unknown> | null; payslip_details: Record<string, unknown> | null } | undefined;
    if (!row || !row.pending_payslip_details) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "No pending bank/statutory ID change found." }, { status: 404 });
    }
    changedFields = Object.keys(row.pending_payslip_details);
    if (body.decision === "approved") {
      await client.query(
        `UPDATE users
         SET payslip_details = COALESCE(payslip_details, '{}'::jsonb) || pending_payslip_details,
             pending_payslip_details = NULL,
             pending_payslip_details_at = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [userId],
      );
    } else {
      await client.query(
        `UPDATE users
         SET pending_payslip_details = NULL,
             pending_payslip_details_at = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [userId],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("POST /api/hrms/approvals bank_change", error);
    return NextResponse.json({ error: "Failed to process bank/ID change." }, { status: 500 });
  } finally {
    client.release();
  }

  await writeAuditLog({
    actorUserId: access.user_id,
    action: `hrms.bank_change.${body.decision}`,
    metadata: { employee_id: userId, fields: changedFields, note: body.note?.trim() || null },
  });
  await createHrmsNotification({
    userId,
    category: "bank_change",
    title: `Bank / statutory ID update ${body.decision}`,
    body:
      body.decision === "approved"
        ? `Your updated ${changedFields.join(", ")} were verified and applied for future payroll.`
        : `Your bank/statutory ID change request was rejected.${body.note ? ` Note: ${body.note}` : ""}`,
    href: "/hrms/my-profile",
  });
  return NextResponse.json({ ok: true });
}
