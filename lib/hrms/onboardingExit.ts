import { pool, query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { createHrmsNotification } from "@/lib/hrms/notifications";

export type WorkflowType = "onboarding" | "exit";

export async function listOnboardingExit(params: {
  actorUserId: number;
  role: string;
  workflowType?: WorkflowType;
  permissions?: Record<string, boolean>;
}) {
  const values: Array<string | number> = [];
  const whereParts: string[] = [];
  let idx = 1;
  const normalizedRole = String(params.role || "").toLowerCase();
  const hasAll =
    normalizedRole === "admin" ||
    normalizedRole === "workspace_owner" ||
    Boolean(params.permissions?.["onboarding_exit.view_all"]);
  const hasTeam = Boolean(params.permissions?.["onboarding_exit.view_team"]);

  if (hasAll) {
    // full access
  } else if (hasTeam) {
    whereParts.push(`(u.reporting_manager_user_id = $${idx} OR e.user_id = $${idx})`);
    idx += 1;
    values.push(params.actorUserId);
  } else {
    whereParts.push(`e.user_id = $${idx++}`);
    values.push(params.actorUserId);
  }

  if (params.workflowType) {
    whereParts.push(`e.workflow_type = $${idx++}`);
    values.push(params.workflowType);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
  const res = await query(
    `
      SELECT
        e.*,
        COALESCE(u.full_name, '') AS user_name,
        (SELECT COUNT(*)::int FROM hrms_assets a WHERE a.assigned_to_user_id = e.user_id AND a.status = 'assigned') AS assigned_asset_count,
        (SELECT COALESCE(SUM(r.amount_inr), 0)::numeric FROM hrms_reimbursements r WHERE r.employee_id = e.user_id AND r.kind = 'loan' AND r.status IN ('approved', 'paid')) AS open_loan_amount
      FROM employee_onboarding_exit e
      JOIN users u ON u.id = e.user_id
      ${whereSql}
      ORDER BY e.updated_at DESC, e.id DESC
    `,
    values,
  );
  return res.rows;
}

export async function createWorkflow(input: {
  userId: number;
  workflowType: WorkflowType;
  checklist?: Record<string, unknown>;
  resignationReason?: string | null;
  noticeStartDate?: string | null;
  noticeEndDate?: string | null;
  actorUserId: number;
}) {
  if (input.noticeStartDate && input.noticeEndDate && input.noticeEndDate < input.noticeStartDate) {
    const err = new Error("Notice end date must be on or after notice start date.");
    (err as Error & { code?: string }).code = "INVALID_DATES";
    throw err;
  }
  const dup = await query(
    `SELECT id FROM employee_onboarding_exit WHERE user_id = $1 AND workflow_type = $2 AND status IN ('in_progress', 'pending') LIMIT 1`,
    [input.userId, input.workflowType],
  );
  if (dup.rowCount) {
    const err = new Error(`An active ${input.workflowType} workflow already exists for this employee.`);
    (err as Error & { code?: string }).code = "DUPLICATE_WORKFLOW";
    throw err;
  }
  const ins = await query(
    `
      INSERT INTO employee_onboarding_exit
      (user_id, workflow_type, checklist, resignation_reason, notice_start_date, notice_end_date, status, created_by_user_id, created_at, updated_at)
      VALUES ($1,$2,$3::jsonb,$4,$5::date,$6::date,'in_progress',$7,NOW(),NOW())
      RETURNING id
    `,
    [
      input.userId,
      input.workflowType,
      JSON.stringify(input.checklist || {}),
      input.resignationReason || null,
      input.noticeStartDate || null,
      input.noticeEndDate || null,
      input.actorUserId,
    ],
  );
  const id = Number(ins.rows[0]?.id || 0);
  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: "hrms.onboarding_exit.created",
    metadata: { workflow_id: id, workflow_type: input.workflowType, user_id: input.userId },
  });
  await createHrmsNotification({
    userId: input.userId,
    category: input.workflowType,
    title: `${input.workflowType === "exit" ? "Exit" : "Onboarding"} workflow started`,
    body: `HR opened an ${input.workflowType} checklist for your profile.`,
    href: "/hrms/my-records#onboarding",
  });
  return id;
}

function isClosingWorkflowStatus(status: string | null | undefined) {
  const normalized = String(status || "").toLowerCase();
  return normalized === "completed" || normalized === "closed";
}

function toIsoDate(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  return s ? s.slice(0, 10) : null;
}

export async function updateWorkflow(input: {
  id: number;
  checklist?: Record<string, unknown>;
  status?: string;
  finalSettlementStatus?: string | null;
  resignationReason?: string | null;
  noticeStartDate?: string | null;
  noticeEndDate?: string | null;
  decision?: "approved" | "rejected" | null;
  actorUserId: number;
}): Promise<{ ok: true; deactivated?: boolean } | { ok: false; code: "NOT_FOUND" | "BLOCKED"; message: string }> {
  const client = await pool.connect();
  let deactivated = false;
  let targetUserId = 0;
  let finalStatus = "";
  let workflowType: WorkflowType = "onboarding";
  try {
    await client.query("BEGIN");
    const currentRes = await client.query(`SELECT * FROM employee_onboarding_exit WHERE id = $1 FOR UPDATE`, [input.id]);
    if (currentRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return { ok: false, code: "NOT_FOUND", message: "Workflow not found." };
    }
    const current = currentRes.rows[0] as any;
    targetUserId = Number(current.user_id);
    workflowType = String(current.workflow_type) as WorkflowType;
    const nextStart = toIsoDate(input.noticeStartDate ?? current.notice_start_date ?? null);
    const nextEnd = toIsoDate(input.noticeEndDate ?? current.notice_end_date ?? null);
    if (nextStart && nextEnd && nextEnd < nextStart) {
      await client.query("ROLLBACK");
      return { ok: false, code: "BLOCKED", message: "Notice end date must be on or after notice start date." };
    }
    const status = input.status || current.status || "in_progress";
    finalStatus = status;

    // Gate completing/closing an exit workflow on unreturned assigned assets
    const closingNow = isClosingWorkflowStatus(status);
    const wasClosed = isClosingWorkflowStatus(current.status);
    if (workflowType === "exit" && closingNow) {
      try {
        const assetRes = await client.query(
          `SELECT COUNT(*)::int AS c FROM hrms_assets WHERE assigned_to_user_id = $1 AND status = 'assigned'`,
          [targetUserId],
        );
        if (Number(assetRes.rows[0]?.c || 0) > 0) {
          await client.query("ROLLBACK");
          return {
            ok: false,
            code: "BLOCKED",
            message: `Return ${assetRes.rows[0].c} assigned asset(s) before completing this exit workflow.`,
          };
        }
      } catch (err: any) {
        if (err?.code !== "42P01") throw err;
      }
    }

    const mergedChecklist = input.checklist
      ? { ...(typeof current.checklist === "object" && current.checklist ? current.checklist : {}), ...input.checklist }
      : current.checklist || {};
    const reopened = wasClosed && status === "in_progress";

    await client.query(
      `
        UPDATE employee_onboarding_exit
        SET
          checklist = $2::jsonb,
          status = $3,
          final_settlement_status = $4,
          resignation_reason = $5,
          notice_start_date = $6::date,
          notice_end_date = $7::date,
          approved_by_user_id = $8,
          approved_at = $9,
          updated_at = NOW()
        WHERE id = $1
      `,
      [
        input.id,
        JSON.stringify(mergedChecklist),
        status,
        input.finalSettlementStatus ?? current.final_settlement_status ?? null,
        input.resignationReason ?? current.resignation_reason ?? null,
        nextStart,
        nextEnd,
        reopened ? null : input.decision ? input.actorUserId : current.approved_by_user_id ?? null,
        reopened ? null : input.decision ? new Date().toISOString() : current.approved_at ?? null,
      ],
    );

    // Completing/closing an exit workflow marks the employee resigned & revokes active sessions
    if (workflowType === "exit" && closingNow && !wasClosed) {
      await client.query(
        `UPDATE users
         SET employment_status = 'resigned',
             is_active = FALSE,
             token_version = COALESCE(token_version, 1) + 1,
             updated_at = NOW()
         WHERE id = $1`,
        [targetUserId],
      );
      deactivated = true;
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: deactivated ? "hrms.onboarding_exit.completed_and_deactivated" : "hrms.onboarding_exit.updated",
    metadata: { workflow_id: input.id, workflow_type: workflowType, decision: input.decision || null, status: finalStatus, deactivated },
  });
  return { ok: true, deactivated };
}

export async function calculateExitSettlementPreview(workflowId: number) {
  const wfRes = await query(
    `SELECT e.id, e.user_id, e.workflow_type, e.notice_start_date::text, e.notice_end_date::text, u.full_name, u.joining_date::text
     FROM employee_onboarding_exit e
     JOIN users u ON u.id = e.user_id
     WHERE e.id = $1 LIMIT 1`,
    [workflowId],
  );
  const wf = wfRes.rows[0] as any;
  if (!wf || wf.workflow_type !== "exit") return null;

  const userId = Number(wf.user_id);
  const [salRes, balRes, loanRes, assetRes] = await Promise.all([
    query(
      `SELECT gross_monthly, paid_days, lop_days FROM payslips WHERE employee_id = $1 ORDER BY year DESC, month DESC LIMIT 1`,
      [userId],
    ).catch(() => ({ rows: [] as any[] })),
    query(
      `SELECT COALESCE(SUM(GREATEST(0, opening_days + accrued_days - used_days)), 0)::numeric AS remaining
       FROM employee_leave_balances WHERE user_id = $1`,
      [userId],
    ).catch(() => ({ rows: [{ remaining: 0 }] })),
    query(
      `SELECT COALESCE(SUM(amount_inr), 0)::numeric AS total FROM hrms_reimbursements WHERE employee_id = $1 AND kind = 'loan' AND status IN ('approved', 'paid')`,
      [userId],
    ).catch(() => ({ rows: [{ total: 0 }] })),
    query(
      `SELECT COUNT(*)::int AS c FROM hrms_assets WHERE assigned_to_user_id = $1 AND status = 'assigned'`,
      [userId],
    ).catch(() => ({ rows: [{ c: 0 }] })),
  ]);

  const lastGross = Number(salRes.rows[0]?.gross_monthly || 0);
  const perDay = lastGross > 0 ? Math.round((lastGross / 30) * 100) / 100 : 0;
  const remainingLeaveDays = Number((balRes.rows[0] as any)?.remaining || 0);
  const leaveEncashmentInr = Math.round(remainingLeaveDays * perDay * 100) / 100;
  const loanRecoveryInr = Number((loanRes.rows[0] as any)?.total || 0);
  const unreturnedAssets = Number((assetRes.rows[0] as any)?.c || 0);
  const joining = wf.joining_date ? new Date(wf.joining_date) : null;
  const exitDt = wf.notice_end_date ? new Date(wf.notice_end_date) : new Date();
  const yearsServed = joining && !Number.isNaN(joining.getTime()) ? Math.max(0, (exitDt.getTime() - joining.getTime()) / (365.25 * 86400_000)) : 0;
  const gratuityEligible = yearsServed >= 5;

  return {
    workflow_id: workflowId,
    employee_id: userId,
    employee_name: String(wf.full_name || ""),
    last_gross_monthly: lastGross,
    per_day_rate: perDay,
    remaining_leave_days: remainingLeaveDays,
    leave_encashment_estimate: leaveEncashmentInr,
    open_loan_recovery: loanRecoveryInr,
    unreturned_assets: unreturnedAssets,
    years_served: Math.round(yearsServed * 100) / 100,
    gratuity_eligible: gratuityEligible,
    net_adjustment_estimate: Math.round((leaveEncashmentInr - loanRecoveryInr) * 100) / 100,
  };
}
