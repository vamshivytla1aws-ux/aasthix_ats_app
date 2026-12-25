import type { PoolClient } from "pg";

export type EmployeeDeleteCountItem = {
  key: string;
  label: string;
  count: number;
  category: "direct_report" | "finance_payroll" | "hr_history" | "linked_record" | "cascade_cleanup";
};

export type EmployeeDeleteTarget = {
  id: number;
  full_name: string;
  email: string;
  role: string;
  employment_status: string;
  employee_code: string;
};

export type EmployeeDeleteInspection = {
  can_delete: boolean;
  blocked_reason: string | null;
  target: EmployeeDeleteTarget;
  blockers: EmployeeDeleteCountItem[];
  warnings: EmployeeDeleteCountItem[];
};

export type Queryable = Pick<PoolClient, "query">;

const TABLE_LABELS: Record<string, string> = {
  salary_structures: "Salary structures",
  payslips: "Payslips",
  payroll_run_items: "Payroll run items",
  hrms_payroll_batch_items: "CTC payroll batch items",
  hrms_payroll_batches: "CTC payroll batches",
  hrms_payslip_revisions: "Payslip revisions",
  hrms_employee_tax_versions: "Employee tax declarations",
  hrms_payroll_policy_versions: "Payroll policy approvals",
  hrms_payroll_company_facts: "Payroll company records",
  hrms_salary_drafts: "Salary drafts",
  hrms_correction_requests: "HRMS correction requests",
  hrms_reimbursements: "Reimbursement / loan claims",
  employee_documents: "Employee documents",
  employee_onboarding_exit: "Onboarding / exit records",
  leave_requests: "Leave requests",
  attendance_corrections: "Attendance corrections",
  wfh_requests: "WFH requests",
  performance_goals: "Performance goals",
  performance_reviews: "Performance reviews",
  performance_peer_feedback: "360° peer feedback",
  employee_manager_map: "Leave approval manager mapping",
  ai_interviews: "AI interviews created by this user",
  disposition_events: "Disposition audit events",
  approval_requests: "Approval requests",
  candidate_gdpr_requests: "GDPR requests",
  finance_books: "Finance books",
  finance_book_commands: "Finance book commands",
  finance_restore_history: "Finance restore history",
  finance_book_accounts: "Finance accounts",
  finance_vouchers: "Finance vouchers",
  finance_voucher_lines: "Finance voucher lines",
  finance_source_archive: "Finance source archives",
  finance_migration_reviews: "Finance migration reviews",
  finance_book_audit: "Finance audit entries",
  finance_partner_agreements: "Finance partner agreements",
  finance_period_locks: "Finance period locks",
  finance_billing_documents: "Finance billing documents",
  finance_settlements: "Finance settlements",
  finance_bill_advances: "Finance bill advances",
  finance_advance_allocations: "Finance advance allocations",
  finance_advance_refunds: "Finance advance refunds",
  finance_bank_imports: "Finance bank imports",
  finance_bank_rows: "Finance bank rows",
  finance_reconciliations: "Finance reconciliations",
  finance_book_documents: "Finance documents",
  hrms_client_invoices: "Client invoices",
  hrms_invoice_profiles: "Invoice profiles",
  user_permissions: "Custom permission overrides",
  user_saved_views: "Saved filter views",
  personal_access_tokens: "API / personal access tokens",
  alerts: "Notifications / alerts",
  user_workspace_preferences: "Workspace preferences",
  push_subscriptions: "Push subscriptions",
};

/**
 * Even when a table has ON DELETE CASCADE, deleting an employee must NEVER silently
 * wipe real financial, payroll, payslip, tax, reimbursement, or HR compliance records.
 */
const PROTECTED_TABLES: Array<{
  table: string;
  columns: string[];
  label: string;
  category: "finance_payroll" | "hr_history";
}> = [
  { table: "salary_structures", columns: ["employee_id"], label: "Salary structures", category: "finance_payroll" },
  { table: "payslips", columns: ["employee_id"], label: "Payslips", category: "finance_payroll" },
  { table: "payroll_run_items", columns: ["employee_id"], label: "Payroll run items", category: "finance_payroll" },
  { table: "hrms_payroll_batch_items", columns: ["employee_id"], label: "CTC payroll batch items", category: "finance_payroll" },
  { table: "hrms_employee_tax_versions", columns: ["employee_id"], label: "Employee tax declarations", category: "finance_payroll" },
  { table: "hrms_salary_drafts", columns: ["employee_id"], label: "Salary drafts", category: "finance_payroll" },
  { table: "hrms_reimbursements", columns: ["employee_id"], label: "Reimbursement / loan claims", category: "finance_payroll" },
  { table: "hrms_correction_requests", columns: ["employee_id"], label: "HRMS correction requests", category: "hr_history" },
  { table: "employee_documents", columns: ["user_id"], label: "Employee documents", category: "hr_history" },
  { table: "leave_requests", columns: ["user_id"], label: "Leave requests", category: "hr_history" },
  { table: "employee_onboarding_exit", columns: ["user_id"], label: "Onboarding / exit records", category: "hr_history" },
  { table: "performance_reviews", columns: ["employee_id"], label: "Performance reviews", category: "hr_history" },
];

const CASCADE_PREVIEW_TABLES: Array<{ table: string; column: string; label: string }> = [
  { table: "user_permissions", column: "user_id", label: "Custom permission overrides" },
  { table: "personal_access_tokens", column: "user_id", label: "API / personal access tokens" },
  { table: "alerts", column: "user_id", label: "Alerts" },
  { table: "user_saved_views", column: "user_id", label: "Saved views" },
  { table: "user_workspace_preferences", column: "user_id", label: "Workspace preferences" },
];

function safeIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) {
    throw new Error(`Unsafe SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

function humanizeTable(table: string): string {
  return TABLE_LABELS[table] || table.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function isPermanentDeleteAllowedRole(role: string | null | undefined): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  return normalized === "admin" || normalized === "workspace_owner";
}

function evaluateRoleGuards(params: {
  target: EmployeeDeleteTarget;
  actorUserId: number;
  actorRole: string;
}): string | null {
  const actorRole = String(params.actorRole || "").trim().toLowerCase();
  const targetRole = String(params.target.role || "").trim().toLowerCase();
  if (!isPermanentDeleteAllowedRole(actorRole)) {
    return "Only administrators and workspace owners can permanently delete employees.";
  }
  if (params.target.id === params.actorUserId) {
    return "You cannot permanently delete your own account.";
  }
  if (targetRole === "workspace_owner") {
    return "Transfer workspace ownership before deleting the workspace owner account.";
  }
  if (targetRole === "admin" && actorRole !== "workspace_owner") {
    return "Only the workspace owner can permanently delete an administrator account.";
  }
  return null;
}

async function tableExistsAndHasColumns(db: Queryable, table: string, columns: string[]): Promise<string[]> {
  const res = await db.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = $1
       AND column_name = ANY($2::text[])`,
    [table, columns],
  );
  return (res.rows || []).map((row) => String((row as { column_name: string }).column_name));
}

export async function inspectEmployeeDeleteBlockers(
  db: Queryable,
  params: { employeeId: number; actorUserId: number; actorRole: string },
): Promise<EmployeeDeleteInspection | null> {
  const userCols = await tableExistsAndHasColumns(db, "users", [
    "employee_code",
    "employment_status",
    "reporting_manager_user_id",
  ]);
  const hasCode = userCols.includes("employee_code");
  const hasStatus = userCols.includes("employment_status");
  const hasManagerCol = userCols.includes("reporting_manager_user_id");

  const targetRes = await db.query(
    `SELECT
       id,
       full_name,
       email,
       COALESCE(role, 'employee') AS role,
       ${hasStatus ? "COALESCE(employment_status, 'active')" : "'active'"} AS employment_status,
       ${hasCode ? "COALESCE(employee_code, '')" : "''"} AS employee_code
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [params.employeeId],
  );
  if (targetRes.rowCount === 0) return null;
  const raw = targetRes.rows[0] as Record<string, unknown>;
  const target: EmployeeDeleteTarget = {
    id: Number(raw.id),
    full_name: String(raw.full_name || ""),
    email: String(raw.email || ""),
    role: String(raw.role || "employee"),
    employment_status: String(raw.employment_status || "active"),
    employee_code: String(raw.employee_code || ""),
  };

  const roleGuardError = evaluateRoleGuards({
    target,
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
  });

  const blockers: EmployeeDeleteCountItem[] = [];
  const checkedTables = new Set<string>();

  // 1. Direct reports (users.reporting_manager_user_id)
  if (hasManagerCol) {
    const drRes = await db.query(
      `SELECT COUNT(*)::int AS c FROM users WHERE reporting_manager_user_id = $1`,
      [params.employeeId],
    );
    const count = Number(drRes.rows[0]?.c || 0);
    if (count > 0) {
      blockers.push({
        key: "users.reporting_manager_user_id",
        label: "Direct reports assigned to this employee",
        count,
        category: "direct_report",
      });
    }
  }

  // 2. Explicit Finance / Payroll / Salary / HRMS compliance tables (even if ON DELETE CASCADE)
  for (const spec of PROTECTED_TABLES) {
    const existingCols = await tableExistsAndHasColumns(db, spec.table, spec.columns);
    if (existingCols.length === 0) continue;
    const where = existingCols.map((col) => `${safeIdent(col)} = $1`).join(" OR ");
    const res = await db.query(`SELECT COUNT(*)::int AS c FROM ${safeIdent(spec.table)} WHERE ${where}`, [
      params.employeeId,
    ]);
    const count = Number(res.rows[0]?.c || 0);
    checkedTables.add(spec.table);
    if (count > 0) {
      blockers.push({
        key: spec.table,
        label: spec.label,
        count,
        category: spec.category,
      });
    }
  }

  // 3. Dynamic discovery of ALL NO ACTION / RESTRICT foreign keys referencing public.users(id)
  const fkRes = await db.query(
    `SELECT
       cls.relname AS table_name,
       att.attname AS column_name
     FROM pg_constraint con
     JOIN pg_class cls ON cls.oid = con.conrelid
     JOIN pg_namespace ns ON ns.oid = cls.relnamespace
     JOIN pg_class ref ON ref.oid = con.confrelid
     JOIN pg_namespace rns ON rns.oid = ref.relnamespace
     JOIN unnest(con.conkey) WITH ORDINALITY AS ck(attnum, ord) ON true
     JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ck.attnum
     WHERE con.contype = 'f'
       AND rns.nspname = 'public'
       AND ref.relname = 'users'
       AND ns.nspname = 'public'
       AND con.confdeltype IN ('a', 'r')
     ORDER BY cls.relname, att.attname`,
  );

  const fkByTable = new Map<string, string[]>();
  for (const row of fkRes.rows || []) {
    const tableName = String((row as { table_name: string }).table_name);
    const colName = String((row as { column_name: string }).column_name);
    if (tableName === "users") continue;
    const arr = fkByTable.get(tableName) || [];
    if (!arr.includes(colName)) arr.push(colName);
    fkByTable.set(tableName, arr);
  }

  for (const [tableName, cols] of Array.from(fkByTable.entries())) {
    // If already checked as protected, still check any additional non-protected FK columns (e.g. closed_by)
    const alreadyBlocker = blockers.some((b) => b.key === tableName);
    if (alreadyBlocker) continue;
    const where = cols.map((col) => `${safeIdent(col)} = $1`).join(" OR ");
    const res = await db.query(`SELECT COUNT(*)::int AS c FROM ${safeIdent(tableName)} WHERE ${where}`, [
      params.employeeId,
    ]);
    const count = Number(res.rows[0]?.c || 0);
    if (count > 0) {
      const category = tableName.startsWith("finance_") || tableName.includes("payroll") || tableName.includes("payslip") || tableName.includes("salary")
        ? "finance_payroll"
        : "linked_record";
      blockers.push({
        key: `${tableName}.${cols.join("+")}`,
        label: humanizeTable(tableName),
        count,
        category,
      });
    }
  }

  // 4. Harmless cascade preview (shown when user has no blockers)
  const warnings: EmployeeDeleteCountItem[] = [];
  for (const item of CASCADE_PREVIEW_TABLES) {
    const existingCols = await tableExistsAndHasColumns(db, item.table, [item.column]);
    if (existingCols.length === 0) continue;
    const res = await db.query(
      `SELECT COUNT(*)::int AS c FROM ${safeIdent(item.table)} WHERE ${safeIdent(item.column)} = $1`,
      [params.employeeId],
    );
    const count = Number(res.rows[0]?.c || 0);
    if (count > 0) {
      warnings.push({
        key: item.table,
        label: item.label,
        count,
        category: "cascade_cleanup",
      });
    }
  }

  const can_delete = !roleGuardError && blockers.length === 0;
  const blocked_reason =
    roleGuardError ||
    (blockers.length > 0
      ? "This employee has linked business, finance, payroll, or audit records and cannot be permanently deleted. Deactivate the account instead to preserve history."
      : null);

  return {
    can_delete,
    blocked_reason,
    target,
    blockers,
    warnings,
  };
}

export type PermanentDeleteResult =
  | { ok: true; deleted: EmployeeDeleteTarget; warnings: EmployeeDeleteCountItem[] }
  | { ok: false; status: number; code: string; message: string; blockers?: EmployeeDeleteCountItem[] };

export async function executePermanentEmployeeDelete(
  client: Queryable,
  params: {
    employeeId: number;
    actorUserId: number;
    actorRole: string;
    confirmEmail: string;
  },
): Promise<PermanentDeleteResult> {
  await client.query("BEGIN");
  try {
    const lockRes = await client.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [params.employeeId]);
    if (lockRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, code: "NOT_FOUND", message: "Employee not found." };
    }

    const inspection = await inspectEmployeeDeleteBlockers(client, {
      employeeId: params.employeeId,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
    });
    if (!inspection) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, code: "NOT_FOUND", message: "Employee not found." };
    }

    const roleGuardError = evaluateRoleGuards({
      target: inspection.target,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
    });
    if (roleGuardError) {
      await client.query("ROLLBACK");
      return { ok: false, status: inspection.target.id === params.actorUserId ? 409 : 403, code: "FORBIDDEN", message: roleGuardError };
    }

    const expectedEmail = inspection.target.email.trim().toLowerCase();
    const providedEmail = String(params.confirmEmail || "").trim().toLowerCase();
    if (!providedEmail || providedEmail !== expectedEmail) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 400,
        code: "CONFIRM_EMAIL_MISMATCH",
        message: `Type "${inspection.target.email}" to confirm permanent deletion.`,
      };
    }

    if (inspection.blockers.length > 0) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        code: "HAS_LINKED_RECORDS",
        message:
          inspection.blocked_reason ||
          "Linked records prevent permanent deletion. Deactivate this employee instead.",
        blockers: inspection.blockers,
      };
    }

    // Write audit event inside the transaction before deleting the user row.
    const hasAudit = await tableExistsAndHasColumns(client, "app_audit_events", ["actor_user_id", "action", "metadata"]);
    if (hasAudit.length === 3) {
      await client.query(
        `INSERT INTO app_audit_events (actor_user_id, action, metadata)
         VALUES ($1, $2, $3::jsonb)`,
        [
          params.actorUserId,
          "hrms.employee.permanently_deleted",
          JSON.stringify({
            deleted_employee_id: inspection.target.id,
            deleted_email: inspection.target.email,
            deleted_name: inspection.target.full_name,
            deleted_role: inspection.target.role,
            deleted_employee_code: inspection.target.employee_code || null,
            deleted_status: inspection.target.employment_status,
            cascade_cleanup_counts: inspection.warnings.map((w) => ({ table: w.key, count: w.count })),
          }),
        ],
      );
    }

    await client.query(`DELETE FROM users WHERE id = $1`, [params.employeeId]);
    await client.query("COMMIT");

    return {
      ok: true,
      deleted: inspection.target,
      warnings: inspection.warnings,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const pgCode =
      error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code || "") : "";
    if (pgCode === "23503") {
      return {
        ok: false,
        status: 409,
        code: "FOREIGN_KEY_CONSTRAINT",
        message:
          "Cannot permanently delete this employee because other records still reference this account. Deactivate instead to preserve history.",
      };
    }
    throw error;
  }
}
