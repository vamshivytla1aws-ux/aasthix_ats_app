import { query } from "@/lib/db";

export type HrmsAnomaly = {
  id: string;
  severity: "warning" | "critical" | "info";
  title: string;
  detail: string;
  href: string;
};

/**
 * Pure deterministic anomaly evaluator for HRMS operational health.
 */
export function buildHrmsAnomalies(input: {
  expiringDocs30d: number;
  stalePendingApprovals: number;
  payrollDeltaPct: number | null;
  attendanceCorrectionSpike: number;
  missingManager: number;
}): HrmsAnomaly[] {
  const anomalies: HrmsAnomaly[] = [];

  if (input.expiringDocs30d > 0) {
    anomalies.push({
      id: "docs-expiring",
      severity: input.expiringDocs30d >= 3 ? "critical" : "warning",
      title: `${input.expiringDocs30d} employee document(s) expiring within 30 days`,
      detail: "Request renewals early to prevent compliance gaps.",
      href: "/hrms/documents",
    });
  }

  if (input.stalePendingApprovals > 0) {
    anomalies.push({
      id: "stale-approvals",
      severity: input.stalePendingApprovals >= 5 ? "critical" : "warning",
      title: `${input.stalePendingApprovals} approval request(s) waiting >3 days`,
      detail: "Clear overdue leave, WFH, correction, or reimbursement items.",
      href: "/hrms/approvals",
    });
  }

  if (input.payrollDeltaPct != null && Math.abs(input.payrollDeltaPct) >= 15) {
    const sign = input.payrollDeltaPct > 0 ? "+" : "";
    anomalies.push({
      id: "payroll-variance",
      severity: Math.abs(input.payrollDeltaPct) >= 30 ? "critical" : "warning",
      title: `Payroll net variance ${sign}${input.payrollDeltaPct}% vs previous month`,
      detail: "Review LOP days, bonuses, and newly added salary packages before approving.",
      href: "/hrms/payroll",
    });
  }

  if (input.attendanceCorrectionSpike >= 5) {
    anomalies.push({
      id: "correction-spike",
      severity: "info",
      title: `${input.attendanceCorrectionSpike} attendance corrections in the last 14 days`,
      detail: "Check check-in rules or biometric/location settings for friction.",
      href: "/hrms/attendance-rules",
    });
  }

  if (input.missingManager > 0) {
    anomalies.push({
      id: "missing-manager",
      severity: "info",
      title: `${input.missingManager} active employee(s) without a reporting manager`,
      detail: "Assign managers so leave and timesheet approvals route properly.",
      href: "/hrms/org-chart",
    });
  }

  return anomalies;
}

export async function detectHrmsAnomalies(input: {
  expiringDocs30d: number;
  missingManager: number;
}): Promise<HrmsAnomaly[]> {
  let stalePendingApprovals = 0;
  let attendanceCorrectionSpike = 0;
  let payrollDeltaPct: number | null = null;

  try {
    const staleRes = await query(
      `SELECT (
         COALESCE((SELECT COUNT(*) FROM leave_requests WHERE status = 'pending' AND created_at < NOW() - INTERVAL '3 days'), 0)
         + COALESCE((SELECT COUNT(*) FROM wfh_requests WHERE status = 'pending' AND created_at < NOW() - INTERVAL '3 days'), 0)
         + COALESCE((SELECT COUNT(*) FROM hrms_reimbursements WHERE status = 'pending' AND created_at < NOW() - INTERVAL '3 days'), 0)
       )::int AS cnt`
    );
    stalePendingApprovals = Number((staleRes.rows[0] as { cnt?: number } | undefined)?.cnt || 0);
  } catch {
    stalePendingApprovals = 0;
  }

  try {
    const corrRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM attendance_corrections WHERE created_at >= NOW() - INTERVAL '14 days'`
    );
    attendanceCorrectionSpike = Number((corrRes.rows[0] as { cnt?: number } | undefined)?.cnt || 0);
  } catch {
    attendanceCorrectionSpike = 0;
  }

  try {
    const prRes = await query(
      `SELECT pr.year, pr.month, COALESCE(SUM(pri.net_salary), 0)::float8 AS total_net
       FROM payroll_runs pr
       JOIN payroll_run_items pri ON pri.payroll_run_id = pr.id
       GROUP BY pr.id, pr.year, pr.month
       ORDER BY pr.year DESC, pr.month DESC
       LIMIT 2`
    );
    if (prRes.rows.length >= 2) {
      const latest = Number((prRes.rows[0] as { total_net?: number }).total_net || 0);
      const prev = Number((prRes.rows[1] as { total_net?: number }).total_net || 0);
      if (prev > 0) {
        payrollDeltaPct = Math.round(((latest - prev) / prev) * 1000) / 10;
      }
    }
  } catch {
    payrollDeltaPct = null;
  }

  return buildHrmsAnomalies({
    expiringDocs30d: input.expiringDocs30d,
    stalePendingApprovals,
    payrollDeltaPct,
    attendanceCorrectionSpike,
    missingManager: input.missingManager,
  });
}
