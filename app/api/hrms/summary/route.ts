import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { query } from "@/lib/db";
import { getHrmsSchemaDiagnostics } from "@/lib/hrms/schemaDiagnostics";
import { indiaTime } from "@/lib/recruitmentIntelligence/domain";
import { detectHrmsAnomalies } from "@/lib/hrms/anomalyDetector";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function safeCount(sql: string, values: Array<string | number> = []) {
  try {
    const res = await query(sql, values);
    return Number(res.rows[0]?.count || 0);
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code?: unknown }).code || "") : "";
    if (code === "42P01" || code === "42703") return 0;
    throw error;
  }
}

async function safeLatestFailure() {
  try {
    const res = await query(
      `
        SELECT action, created_at
        FROM app_audit_events
        WHERE action ILIKE '%blocked%' OR action ILIKE '%failed%'
        ORDER BY created_at DESC
        LIMIT 1
      `,
      [],
    );
    if (res.rowCount === 0) return null;
    return {
      action: String(res.rows[0].action || ""),
      at: String(res.rows[0].created_at || ""),
    };
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code?: unknown }).code || "") : "";
    if (code === "42P01" || code === "42703") return null;
    console.warn("[hrms-summary] latest failure query error", error instanceof Error ? error.message : "unknown");
    return null;
  }
}

export async function GET() {
  const auth = await requirePermission("dashboard.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.access.role === "employee" || !["employee_directory.manage", "payroll.run", "salary.manage"].some((key) => auth.access.permissions[key])) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { day: istDay } = indiaTime(new Date());
  const year = Number(istDay.slice(0, 4));
  const month = Number(istDay.slice(5, 7));

  const [
    pendingLeave,
    pendingCorrections,
    pendingWfh,
    pendingOnboardingExit,
    pendingReimbursements,
    pendingBankChanges,
    payrollRunRes,
    missingManager,
    incompleteProfiles,
    docsExpiringSoon,
    diagnostics,
    lastFailure,
  ] = await Promise.all([
    safeCount(`SELECT COUNT(*)::int AS count FROM leave_requests WHERE status = 'pending'`),
    safeCount(`SELECT COUNT(*)::int AS count FROM attendance_corrections WHERE status = 'pending'`),
    safeCount(`SELECT COUNT(*)::int AS count FROM wfh_requests WHERE status = 'pending'`),
    safeCount(`SELECT COUNT(*)::int AS count FROM employee_onboarding_exit WHERE status = 'in_progress'`),
    safeCount(`SELECT COUNT(*)::int AS count FROM hrms_reimbursements WHERE status = 'pending'`),
    safeCount(`SELECT COUNT(*)::int AS count FROM users WHERE pending_payslip_details IS NOT NULL`),
    query(`SELECT id, status FROM payroll_runs WHERE month = $1 AND year = $2 LIMIT 1`, [month, year]).catch(() => ({ rows: [] as any[] })),
    safeCount(`SELECT COUNT(*)::int AS count FROM users WHERE COALESCE(employment_status,'active')='active' AND COALESCE(is_active, TRUE) = TRUE AND reporting_manager_user_id IS NULL`),
    safeCount(`SELECT COUNT(*)::int AS count FROM users WHERE COALESCE(employment_status,'active')='active' AND COALESCE(is_active, TRUE) = TRUE AND (COALESCE(phone,'')='' OR COALESCE(department,'')='' OR COALESCE(designation,'')='' OR joining_date IS NULL)`),
    safeCount(`SELECT COUNT(*)::int AS count FROM employee_documents WHERE expiry_date IS NOT NULL AND expiry_date <= CURRENT_DATE + INTERVAL '30 days'`),
    getHrmsSchemaDiagnostics(),
    safeLatestFailure(),
  ]);

  const payrollRun = payrollRunRes.rows?.[0] ?? null;
  const payrollStatus = payrollRun ? String(payrollRun.status || "draft") : "draft";
  const pendingTotal =
    pendingLeave + pendingCorrections + pendingWfh + pendingOnboardingExit + pendingReimbursements + pendingBankChanges;
  const anomalies = await detectHrmsAnomalies({
    expiringDocs30d: docsExpiringSoon,
    missingManager,
  });

  return NextResponse.json({
    operation_status: "success",
    summary: {
      anomalies,
      pending_approvals: {
        leave: pendingLeave,
        attendance_corrections: pendingCorrections,
        wfh: pendingWfh,
        onboarding_exit: pendingOnboardingExit,
        reimbursements: pendingReimbursements,
        bank_changes: pendingBankChanges,
        total: pendingTotal,
      },
      payroll: {
        month,
        year,
        run_id: payrollRun ? Number(payrollRun.id) : null,
        status: payrollStatus,
      },
      setup_gaps: {
        missing_manager: missingManager,
        incomplete_profiles: incompleteProfiles,
        total: missingManager + incompleteProfiles,
      },
      compliance: {
        expiring_documents_30d: docsExpiringSoon,
      },
      diagnostics: {
        status: diagnostics.status,
        missing_tables: diagnostics.missing_tables,
        missing_columns: diagnostics.missing_columns,
      },
      last_failure: lastFailure,
      quick_actions: [
        { label: "Approvals inbox", href: "/hrms/approvals" },
        { label: "Add employee", href: "/hrms/employees" },
        { label: "Set CTC", href: "/hrms/ctc" },
        { label: "Run payroll", href: "/hrms/payroll" },
      ],
    },
  });
}
