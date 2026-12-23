import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { getEmployeeSelfProfile } from "@/lib/hrms/employeeDirectory";
import { query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { maskPayslipDetails, PAYSLIP_DETAIL_FIELDS } from "@/lib/hrms/payslipDetails";
import { isHrmsSelfOnly } from "@/lib/hrms/accessRoles";
import { currentPayrollMonth } from "@/lib/salary/monthDays";
import { notifyHrmsApprovers } from "@/lib/hrms/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requirePermission("employee_directory.view_self");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const [profile, details] = await Promise.all([
      getEmployeeSelfProfile(auth.access.user_id),
      query(
        `SELECT jsonb_build_object(
           'bankAccountNumber', s.bank_account_number, 'pan', s.pan, 'uanNumber', s.uan_number, 'pfNumber', s.pf_number
         ) || COALESCE(to_jsonb(u)->'payslip_details', '{}'::jsonb) AS details,
         to_jsonb(u)->'pending_payslip_details' AS pending_details
         FROM users u LEFT JOIN LATERAL (
           SELECT bank_account_number, pan, uan_number, pf_number FROM salary_structures
           WHERE employee_id = u.id AND effective_from <= $2::date
           ORDER BY effective_from DESC, created_at DESC, id DESC LIMIT 1
         ) s ON true WHERE u.id = $1`,
        [auth.access.user_id, `${currentPayrollMonth()}-01`],
      ),
    ]);
    if (!profile) return NextResponse.json({ error: "Employee profile not found." }, { status: 404 });
    return NextResponse.json(
      {
        profile,
        payslipDetails: maskPayslipDetails(details.rows[0]?.details),
        pendingPayslipDetails: details.rows[0]?.pending_details
          ? maskPayslipDetails(details.rows[0].pending_details)
          : null,
        canEditPayslipDetails: isHrmsSelfOnly(auth.access.role),
        canViewPay: auth.access.permissions["salary.view"] === true,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("GET /api/hrms/profile/me", error);
    return NextResponse.json({ error: "Failed to load employee profile." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requirePermission("employee_directory.view_self");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!isHrmsSelfOnly(auth.access.role)) return NextResponse.json({ error: "Use the HR employee editor." }, { status: 403 });

  const payload = await request.json().catch(() => null);
  const allowed = new Set<string>(["phone", ...PAYSLIP_DETAIL_FIELDS.map((field) => field.key)]);
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    !Object.keys(payload).length ||
    Object.entries(payload).some(([key, value]) => !allowed.has(key) || typeof value !== "string")
  ) {
    return NextResponse.json({ error: "Only your phone and payslip details can be updated here." }, { status: 400 });
  }
  const details: Record<string, string> = {};
  for (const field of PAYSLIP_DETAIL_FIELDS) {
    if (payload[field.key] === undefined) continue;
    const value =
      field.key === "bankName" ? payload[field.key].trim() : payload[field.key].trim().toUpperCase();
    if (!field.pattern.test(value)) return NextResponse.json({ error: field.error }, { status: 400 });
    details[field.key] = value;
  }
  const phone = payload.phone?.trim();
  if (phone && (!/^\+?[0-9 ()-]{7,25}$/.test(phone) || phone.replace(/\D/g, "").length < 7)) {
    return NextResponse.json({ error: "Enter a valid phone number." }, { status: 400 });
  }
  try {
    const hasBankChanges = Object.keys(details).length > 0;
    const saved = await query(
      `UPDATE users SET
         pending_payslip_details = CASE WHEN $5::boolean THEN COALESCE(pending_payslip_details, '{}'::jsonb) || $2::jsonb ELSE pending_payslip_details END,
         pending_payslip_details_at = CASE WHEN $5::boolean THEN NOW() ELSE pending_payslip_details_at END,
         phone = CASE WHEN $3::boolean THEN $4 ELSE phone END,
         updated_at = NOW()
       WHERE id = $1 RETURNING id, full_name`,
      [auth.access.user_id, JSON.stringify(details), phone !== undefined, phone || null, hasBankChanges],
    );
    if (!saved.rowCount) return NextResponse.json({ error: "Employee profile not found." }, { status: 404 });
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: hasBankChanges ? "hrms.self_payslip_details_submitted_for_approval" : "hrms.self_phone_updated",
      metadata: { fields: Object.keys(payload), pending_hr_approval: hasBankChanges },
    });
    if (hasBankChanges) {
      await notifyHrmsApprovers({
        category: "bank_change",
        title: "Bank / statutory ID change awaiting approval",
        body: `${String(saved.rows[0].full_name || "An employee")} submitted updated ${Object.keys(details).join(", ")}. Payroll continues using verified details until approved.`,
        href: "/hrms/approvals",
        excludeUserId: auth.access.user_id,
      });
    }
    return NextResponse.json(
      {
        ok: true,
        pendingApproval: hasBankChanges,
        message: hasBankChanges
          ? "Bank/statutory ID changes were submitted for HR approval. Payroll will keep using verified details until approved."
          : "Phone number updated.",
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Unable to save self-service payslip details", (error as { code?: string })?.code);
    return NextResponse.json({ error: "Could not save your details. Please try again." }, { status: 500 });
  }
}
