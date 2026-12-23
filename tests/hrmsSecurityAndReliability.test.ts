import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const state = vi.hoisted(() => ({
  db: null as any,
  access: { user_id: 1, role: "workspace_owner", permissions: {} as Record<string, boolean> },
}));

vi.mock("@/lib/db", () => {
  const query = async (sql: string, values?: unknown[]) => {
    const result = await state.db.query(sql, values);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  let txQueue = Promise.resolve();
  return {
    query,
    pool: {
      connect: async () => {
        let releaseTx!: () => void;
        const prev = txQueue;
        txQueue = new Promise<void>((resolve) => {
          releaseTx = resolve;
        });
        await prev;
        let released = false;
        return {
          query,
          release() {
            if (!released) {
              released = true;
              releaseTx();
            }
          },
        };
      },
    },
  };
});

vi.mock("@/lib/rbac", async (original) => ({
  ...(await original<typeof import("@/lib/rbac")>()),
  getAuthAccess: async () => state.access,
  requirePermission: async (key: string) =>
    state.access.role === "admin" || state.access.role === "workspace_owner" || state.access.permissions[key]
      ? { ok: true, access: state.access }
      : { ok: false, status: 403, error: "Forbidden" },
}));

import { getEffectivePermissions } from "@/lib/rbac";
import { amountToRupeesWords } from "@/lib/salary/numberToWords";
import {
  approvePayrollRun,
  createOrUpdatePayrollRun,
  lockPayrollRun,
  unlockPayrollRun,
} from "@/lib/hrms/payroll";
import {
  cancelLeaveRequest,
  createLeaveRequest,
  decideLeaveRequest,
  ensureAccrual,
  updateLeavePolicies,
} from "@/lib/leave";
import { getEmployeeCompliance, replaceDocumentPolicies, storeEmployeeDocument } from "@/lib/hrms/documents";
import {
  calculateExitSettlementPreview,
  createWorkflow,
  updateWorkflow,
} from "@/lib/hrms/onboardingExit";
import { createEmployee, importEmployees, updateEmployee } from "@/lib/hrms/employeeDirectory";
import { getHrmsSchemaDiagnostics } from "@/lib/hrms/schemaDiagnostics";
import { PATCH as decideCorrectionApi } from "@/app/api/hrms/attendance-corrections/route";
import { GET as neftExport } from "@/app/api/hrms/payroll/neft-export/route";
import { GET as statutoryExport } from "@/app/api/hrms/payroll/statutory-export/route";
import { GET as summaryApi } from "@/app/api/hrms/summary/route";
import { POST as createClaim, PATCH as decideClaim } from "@/app/api/hrms/reimbursements/route";
import { POST as createAsset, PATCH as updateAsset } from "@/app/api/hrms/assets/route";

async function runMigration(name: string) {
  await state.db.exec(await readFile(`migrations/${name}`, "utf8"));
}

function jsonReq(method: string, body: unknown, url = "http://localhost/test") {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("HRMS reliability & security (6-pillar suite)", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL DEFAULT 'employee',
        password_hash TEXT,
        is_active BOOLEAN DEFAULT true,
        token_version INTEGER DEFAULT 1,
        first_login_completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE app_audit_events (
        id SERIAL PRIMARY KEY,
        actor_user_id INTEGER,
        action TEXT,
        metadata JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE user_permissions (
        user_id INTEGER REFERENCES users(id),
        permission_key TEXT,
        allowed BOOLEAN,
        updated_at TIMESTAMPTZ,
        UNIQUE(user_id, permission_key)
      );
    `);
    for (const name of [
      "0064_employee_attendance.sql",
      "0065_timesheet_module.sql",
      "0066_shift_timings_and_timesheet_self_access.sql",
      "0073_salary_module.sql",
      "0074_hrms_leave_module.sql",
      "0075_hrms_enterprise_modules.sql",
      "0076_payroll_locked_status.sql",
      "0077_hrms_doc_compliance_payroll_controls.sql",
      "0078_payslip_tax_sheet_snapshot.sql",
      "0086_salary_defined_work_days.sql",
      "0104_employee_directory_baseline.sql",
      "0108_agreed_salary_breakup.sql",
      "0109_payslip_employee_snapshot.sql",
      "0110_employee_job_details.sql",
      "0111_hrms_salary_review_and_corrections.sql",
      "0118_temporary_password_onboarding.sql",
      "0119_employee_payslip_details.sql",
      "0130_hrms_reliability_approvals.sql",
    ]) {
      await runMigration(name);
    }
    const phase4b = await readFile("migrations/0122_phase4b_core.sql", "utf8");
    const assetsStart = phase4b.indexOf("CREATE TABLE IF NOT EXISTS hrms_assets");
    const poolsStart = phase4b.indexOf("CREATE TABLE IF NOT EXISTS talent_pools");
    await state.db.exec(phase4b.slice(assetsStart, poolsStart));
  }, 30_000);

  afterAll(async () => {
    await state.db?.close();
  });

  beforeEach(async () => {
    await state.db.exec(
      "TRUNCATE hrms_notifications, hrms_assets, hrms_reimbursements, employee_onboarding_exit, employee_documents, hrms_document_policies, payroll_runs, payslip_line_items, payslips, salary_structures, leave_requests, employee_leave_balances, attendance_corrections, users, app_audit_events RESTART IDENTITY CASCADE",
    );
    await state.db.query("INSERT INTO users (full_name, email, role) VALUES ('Owner HR', 'owner@example.test', 'workspace_owner')");
    await state.db.query("INSERT INTO users (full_name, email, role) VALUES ('Second Approver', 'hr2@example.test', 'hr')");
    state.access = {
      user_id: 1,
      role: "workspace_owner",
      permissions: getEffectivePermissions("workspace_owner", new Map()),
    };
  });

  it("formats rupees in words safely including paise rollover and negatives", () => {
    expect(amountToRupeesWords(100.996)).toBe("One Hundred One Rupees Only");
    expect(amountToRupeesWords(-250.5)).toBe("Minus Two Hundred Fifty Rupees and Fifty Paise Only");
    expect(amountToRupeesWords(125000)).toBe("One Lakh Twenty Five Thousand Rupees Only");
    expect(amountToRupeesWords(0)).toBe("Zero Rupees Only");
  });

  it("prevents indirect reporting-manager cycles and recovers savepoints during import", async () => {
    const a = await createEmployee({ employeeIdCode: "EMP-A", fullName: "Alice", email: "alice@example.test", status: "active", role: "employee" }, 1);
    const b = await createEmployee({ employeeIdCode: "EMP-B", fullName: "Bob", email: "bob@example.test", reportingManagerUserId: a, status: "active", role: "employee" }, 1);
    const c = await createEmployee({ employeeIdCode: "EMP-C", fullName: "Carol", email: "carol@example.test", reportingManagerUserId: b, status: "active", role: "employee" }, 1);
    await expect(updateEmployee(a, { employeeIdCode: "EMP-A", fullName: "Alice", email: "alice@example.test", reportingManagerUserId: c, status: "active", role: "employee" }, 1)).rejects.toThrow(/cycle/i);

    const imported = await importEmployees(
      [{ employeeIdCode: "", fullName: "Dana", email: "dana@example.test", status: "active", role: "employee" }],
      1,
    );
    expect(imported.created).toBe(1);
  });

  it("rolls back document policies safely and treats expired docs as non-compliant", async () => {
    const emp = await createEmployee({ employeeIdCode: "EMP-DOC", fullName: "Doc Emp", email: "doc@example.test", status: "active", role: "employee" }, 1);
    await replaceDocumentPolicies(
      [{ category: "id_proof", isMandatory: true, isActive: true }],
      1,
    );
    await storeEmployeeDocument({
      employeeId: emp,
      category: "id_proof",
      fileName: "old-id.pdf",
      fileType: "application/pdf",
      fileSize: 10,
      fileBuffer: Buffer.from("pdf"),
      expiryDate: "2020-01-01",
      uploadedByUserId: 1,
    });
    const compliance = await getEmployeeCompliance({ employeeId: emp });
    expect(compliance?.expired).toHaveLength(1);
    expect(compliance?.compliant).toBe(false);
  });

  it("enforces payroll maker-checker, empty-month guard, unlock cleanup, and export gates", async () => {
    const emp = await createEmployee({ employeeIdCode: "EMP-PAY", fullName: "Pay Emp", email: "pay@example.test", status: "active", role: "employee" }, 1);
    const runId = await createOrUpdatePayrollRun({ month: 8, year: 2026, actorUserId: 1 });

    // Empty month cannot be approved even by another user
    await expect(approvePayrollRun(runId, 2)).rejects.toMatchObject({ code: "PAYROLL_EMPTY" });
    // NEFT and statutory PF export are gated until approved/locked
    expect((await neftExport(new Request("http://localhost/api/hrms/payroll/neft-export?month=8&year=2026"))).status).toBe(409);
    expect((await statutoryExport(new Request("http://localhost/api/hrms/payroll/statutory-export?type=pf_ecr&month=8&year=2026"))).status).toBe(409);

    // Insert a sample payslip + Basic earning & PF deduction
    const salRes = await state.db.query(
      `INSERT INTO salary_structures (employee_id, employee_code, ctc_annual, salary_month, effective_from, tax_regime)
       VALUES ($1, 'EMP-PAY', 600000, '2026-08-01', '2026-08-01', 'manual_tds') RETURNING id`,
      [emp],
    );
    const slipRes = await state.db.query(
      `INSERT INTO payslips (employee_id, salary_structure_id, month, year, paid_days, lop_days, gross_monthly, total_deductions, net_salary, net_salary_words)
       VALUES ($1, $2, 8, 2026, 31, 0, 50000, 1800, 48200, 'Forty Eight Thousand Two Hundred Rupees Only') RETURNING id`,
      [emp, salRes.rows[0].id],
    );
    await state.db.query(
      `INSERT INTO payslip_line_items (payslip_id, item_class, name, amount_for_month)
       VALUES ($1, 'earning', 'Basic Salary', 12000), ($1, 'deduction', 'Employee PF', 1440)`,
      [slipRes.rows[0].id],
    );

    // Maker cannot self-approve; null generator also blocked
    await expect(approvePayrollRun(runId, 1)).rejects.toMatchObject({ code: "MAKER_CHECKER_BLOCKED" });
    await state.db.query("UPDATE payroll_runs SET generated_by_user_id = NULL WHERE id = $1", [runId]);
    await expect(approvePayrollRun(runId, 2)).rejects.toMatchObject({ code: "MAKER_CHECKER_BLOCKED" });
    await state.db.query("UPDATE payroll_runs SET generated_by_user_id = 1 WHERE id = $1", [runId]);

    await approvePayrollRun(runId, 2);
    await lockPayrollRun(runId, 2);

    const pfCsv = await statutoryExport(new Request("http://localhost/api/hrms/payroll/statutory-export?type=pf_ecr&month=8&year=2026"));
    expect(pfCsv.status).toBe(200);
    const pfText = await pfCsv.text();
    expect(pfText).toContain("12000"); // Prefers Basic Salary (12000) instead of gross (50000 capped at 15000)

    await unlockPayrollRun(runId, 1, "Fix attendance");
    const runRow = (await state.db.query("SELECT status, locked_by_user_id, locked_at FROM payroll_runs WHERE id = $1", [runId])).rows[0];
    expect(runRow).toMatchObject({ status: "generated", locked_by_user_id: null, locked_at: null });
  });

  it("caps future leave accrual, blocks self-approval, rejects negative policy, and guards locked cancellations", async () => {
    const emp = await createEmployee({ employeeIdCode: "EMP-LV", fullName: "Leave Emp", email: "leave@example.test", status: "active", role: "employee" }, 1);
    await expect(updateLeavePolicies(1, { casual_accrual_monthly: -1 })).rejects.toThrow(/Invalid leave policy/i);

    await ensureAccrual(emp, "2099-12-31");
    const bal = (await state.db.query("SELECT accrued_days, last_accrual_month::text FROM employee_leave_balances WHERE user_id = $1 AND leave_type = 'casual'", [emp])).rows[0];
    expect(Number(bal.accrued_days)).toBeLessThanOrEqual(3); // Capped at current date, not 2099

    const req = await createLeaveRequest({ userId: emp, leaveType: "casual", fromDate: "2027-01-11", toDate: "2027-01-11" });
    await expect(
      decideLeaveRequest({ actorUserId: emp, actorRole: "admin", requestId: req.id, decision: "approved" }),
    ).rejects.toThrow(/own leave request/i);
    await decideLeaveRequest({ actorUserId: 1, actorRole: "workspace_owner", canApproveAll: true, requestId: req.id, decision: "approved" });

    // Lock January 2027 payroll and confirm future approved leave cannot be cancelled
    await state.db.query("INSERT INTO payroll_runs (month, year, status) VALUES (1, 2027, 'locked')");
    await expect(cancelLeaveRequest({ actorUserId: emp, requestId: req.id })).rejects.toThrow(/payroll/i);
  });

  it("blocks double-deciding attendance corrections with 409", async () => {
    const emp = await createEmployee({ employeeIdCode: "EMP-ATT", fullName: "Att Emp", email: "att@example.test", status: "active", role: "employee" }, 1);
    const ins = await state.db.query(
      `INSERT INTO attendance_corrections (user_id, attendance_date, reason, status)
       VALUES ($1, '2026-05-05', 'Forgot punch', 'pending') RETURNING id`,
      [emp],
    );
    const cid = Number(ins.rows[0].id);
    expect((await decideCorrectionApi(jsonReq("PATCH", { id: cid, decision: "approved" }))).status).toBe(200);
    expect((await decideCorrectionApi(jsonReq("PATCH", { id: cid, decision: "rejected" }))).status).toBe(409);
  });

  it("enforces reimbursement transitions, self-approval block, and asset validation", async () => {
    const claimRes = await createClaim(jsonReq("POST", { kind: "reimbursement", title: "Cab", amount_inr: 500 }));
    expect(claimRes.status).toBe(201);
    const claimId = (await claimRes.json()).claim.id;
    // Owner cannot self-approve own claim
    expect((await decideClaim(jsonReq("PATCH", { id: claimId, status: "approved" }))).status).toBe(403);
    // Second HR approver cannot skip straight to 'paid'
    state.access = { user_id: 2, role: "hr", permissions: getEffectivePermissions("hr", new Map([["salary.manage", true]])) };
    expect((await decideClaim(jsonReq("PATCH", { id: claimId, status: "paid" }))).status).toBe(409);
    expect((await decideClaim(jsonReq("PATCH", { id: claimId, status: "approved" }))).status).toBe(200);
    expect((await decideClaim(jsonReq("PATCH", { id: claimId, status: "paid" }))).status).toBe(200);

    // Asset negative cost rejected & available cannot retain assignee
    state.access = { user_id: 1, role: "workspace_owner", permissions: getEffectivePermissions("workspace_owner", new Map()) };
    expect((await createAsset(jsonReq("POST", { asset_tag: "AST-NEG", name: "Bad", cost_inr: -10 }))).status).toBe(400);
    const good = await createAsset(jsonReq("POST", { asset_tag: "AST-1", name: "Laptop", assigned_to_user_id: 2 }));
    expect(good.status).toBe(201);
    const assetId = (await good.json()).asset.id;
    expect((await updateAsset(jsonReq("PATCH", { id: assetId, status: "available", assigned_to_user_id: 2 }))).status).toBe(400);
  });

  it("gates exit completion on assets, auto-deactivates on close, and previews F&F settlement", async () => {
    const emp = await createEmployee({ employeeIdCode: "EMP-EX", fullName: "Exit Emp", email: "exit@example.test", joiningDate: "2020-01-01", status: "active", role: "employee" }, 1);
    await state.db.query("INSERT INTO hrms_assets (asset_tag, name, status, assigned_to_user_id) VALUES ('AST-EXIT', 'MacBook', 'assigned', $1)", [emp]);
    await state.db.query("INSERT INTO hrms_reimbursements (employee_id, kind, title, amount_inr, status) VALUES ($1, 'loan', 'Advance', 5000, 'approved')", [emp]);
    await state.db.query("INSERT INTO employee_leave_balances (user_id, leave_type, opening_days, accrued_days, used_days) VALUES ($1, 'casual', 3, 0, 0)", [emp]);

    const wfId = await createWorkflow({ userId: emp, workflowType: "exit", noticeStartDate: "2026-08-01", noticeEndDate: "2026-08-31", actorUserId: 1 });
    await expect(createWorkflow({ userId: emp, workflowType: "exit", actorUserId: 1 })).rejects.toMatchObject({ code: "DUPLICATE_WORKFLOW" });

    // Even legacy 'closed' status enforces asset return gate
    const blocked = await updateWorkflow({ id: wfId, status: "closed", actorUserId: 1 });
    expect(blocked).toMatchObject({ ok: false, code: "BLOCKED" });

    const preview = await calculateExitSettlementPreview(wfId);
    expect(preview).toMatchObject({ unreturned_assets: 1, open_loan_recovery: 5000, remaining_leave_days: 3, gratuity_eligible: true });

    await state.db.query("UPDATE hrms_assets SET status = 'available', assigned_to_user_id = NULL WHERE asset_tag = 'AST-EXIT'");
    const done = await updateWorkflow({ id: wfId, status: "completed", actorUserId: 1 });
    expect(done).toMatchObject({ ok: true, deactivated: true });

    const u = (await state.db.query("SELECT employment_status, is_active, token_version FROM users WHERE id = $1", [emp])).rows[0];
    expect(u).toMatchObject({ employment_status: "resigned", is_active: false, token_version: 2 });
  });

  it("reports real pending counts from /api/hrms/summary and clean schema diagnostics", async () => {
    const res = await summaryApi();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.pending_approvals).toHaveProperty("reimbursements");
    expect(body.summary.pending_approvals).toHaveProperty("bank_changes");
    expect(body.summary.pending_approvals).toHaveProperty("total");

    const diag = await getHrmsSchemaDiagnostics();
    expect(diag.missing_tables).not.toContain("hrms_notifications");
    expect(diag.missing_columns).not.toContain("users.pending_payslip_details");
  });
});
