import { query } from "@/lib/db";

export type HrmsSchemaDiagnostics = {
  status: "healthy" | "warning";
  missing_tables: string[];
  missing_columns: string[];
  checked_at: string;
  recommended_migrations: string[];
  checked_query_paths?: string[];
};

const EXPECTED_TABLES = [
  "attendance_shift_rules",
  "attendance_corrections",
  "attendance_records",
  "wfh_requests",
  "leave_requests",
  "employee_leave_balances",
  "holiday_calendar",
  "employee_manager_map",
  "employee_documents",
  "hrms_document_policies",
  "employee_onboarding_exit",
  "hrms_assets",
  "hrms_reimbursements",
  "hrms_correction_requests",
  "hrms_payroll_batches",
  "hrms_payroll_batch_items",
  "hrms_payslip_revisions",
  "hrms_notifications",
  "hrms_invoice_profiles",
  "hrms_client_invoices",
  "payroll_runs",
  "payslips",
  "timesheet_headers",
] as const;

const EXPECTED_COLUMNS = [
  { table: "users", column: "employee_code" },
  { table: "users", column: "employment_status" },
  { table: "users", column: "reporting_manager_user_id" },
  { table: "users", column: "pending_payslip_details" },
  { table: "employee_documents", column: "expiry_date" },
  { table: "payroll_runs", column: "locked_by_user_id" },
  { table: "payroll_runs", column: "locked_at" },
  { table: "payroll_runs", column: "unlocked_by_user_id" },
  { table: "payroll_runs", column: "unlocked_at" },
  { table: "payroll_runs", column: "unlock_reason" },
] as const;

const MIGRATION_HINTS: Record<string, string> = {
  "users.employee_code": "Run migrations including 0076/0077 and employee directory migrations.",
  "users.employment_status": "Run employee directory baseline migrations.",
  "users.reporting_manager_user_id": "Run employee directory baseline migrations.",
  "users.pending_payslip_details": "Run migration 0130_hrms_reliability_approvals.sql",
  "hrms_invoice_profiles": "Run migration 0131_hrms_client_invoices.sql",
  "hrms_client_invoices": "Run migration 0131_hrms_client_invoices.sql",
  "employee_documents.expiry_date": "Run migration 0077_hrms_doc_compliance_payroll_controls.sql",
  "payroll_runs.locked_by_user_id": "Run migration 0077_hrms_doc_compliance_payroll_controls.sql",
  "payroll_runs.locked_at": "Run migration 0077_hrms_doc_compliance_payroll_controls.sql",
  "payroll_runs.unlocked_by_user_id": "Run migration 0077_hrms_doc_compliance_payroll_controls.sql",
  "payroll_runs.unlocked_at": "Run migration 0077_hrms_doc_compliance_payroll_controls.sql",
  "payroll_runs.unlock_reason": "Run migration 0077_hrms_doc_compliance_payroll_controls.sql",
};

export function diagnosticsOperationStatus(input: HrmsSchemaDiagnostics): "success" | "partial" {
  return input.status === "warning" ? "partial" : "success";
}

export async function getHrmsSchemaDiagnostics(): Promise<HrmsSchemaDiagnostics> {
  const [tableRes, columnRes] = await Promise.all([
    query(
      `
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
      `,
      [],
    ),
    query(
      `
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
      `,
      [],
    ),
  ]);

  const tableSet = new Set((tableRes.rows as Array<{ table_name: string }>).map((row) => row.table_name));
  const columnSet = new Set(
    (columnRes.rows as Array<{ table_name: string; column_name: string }>).map((row) => `${row.table_name}.${row.column_name}`),
  );

  const missingTables = EXPECTED_TABLES.filter((tableName) => !tableSet.has(tableName));
  const missingColumns = EXPECTED_COLUMNS
    .map((item) => `${item.table}.${item.column}`)
    .filter((key) => !columnSet.has(key));

  const recommendedMigrations = Array.from(
    new Set(
      missingColumns
        .map((key) => MIGRATION_HINTS[key])
        .filter((item): item is string => Boolean(item)),
    ),
  );

  return {
    status: missingTables.length > 0 || missingColumns.length > 0 ? "warning" : "healthy",
    missing_tables: [...missingTables],
    missing_columns: [...missingColumns],
    checked_at: new Date().toISOString(),
    recommended_migrations: recommendedMigrations,
    checked_query_paths: [
      "lib/hrms/employeeDirectory.ts:listEmployees",
      "lib/hrms/employeeDirectory.ts:createEmployee",
      "lib/hrms/employeeDirectory.ts:updateEmployee",
      "lib/hrms/employeeDirectory.ts:importEmployees",
      "lib/hrms/employeeDirectory.ts:applyImportConflictChecks",
    ],
  };
}
