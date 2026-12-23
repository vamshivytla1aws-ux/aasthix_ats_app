import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { toCsv } from "@/lib/hrms/csv";
import {
  approvePayrollRun,
  createOrUpdatePayrollRun,
  listPayrollVariance,
  lockPayrollRun,
  listPayrollHistoryForEmployee,
  listPayrollRuns,
  unlockPayrollRun,
} from "@/lib/hrms/payroll";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requirePermission("payroll.run");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  const canReadSalaries =
    auth.access.role === "admin" ||
    auth.access.role === "workspace_owner" ||
    auth.access.permissions["salary.view"] === true ||
    auth.access.permissions["payroll.approve"] === true;
  const url = new URL(request.url);
  const employeeId = Number(url.searchParams.get("employeeId") || 0);
  const month = Number(url.searchParams.get("month") || 0);
  const year = Number(url.searchParams.get("year") || 0);
  const view = (url.searchParams.get("view") || "").toLowerCase();
  const format = (url.searchParams.get("format") || "").toLowerCase();
  if ((view === "variance" || employeeId > 0 || (format === "csv" && month > 0 && year > 0)) && !canReadSalaries) {
    return NextResponse.json({ error: "Forbidden: salary.view permission is required for payroll salary details." }, { status: 403 });
  }
  if (view === "variance") {
    if (
      !Number.isInteger(month) ||
      !Number.isInteger(year) ||
      !(month >= 1 && month <= 12) ||
      !(year >= 2000 && year <= 9999)
    ) {
      return NextResponse.json(
        { error: "Valid month and year are required for variance." },
        { status: 400 },
      );
    }
    const variance = await listPayrollVariance(month, year);
    return NextResponse.json({ variance, month, year });
  }
  const [runs, history] = await Promise.all([
    listPayrollRuns(),
    employeeId > 0
      ? listPayrollHistoryForEmployee(employeeId)
      : Promise.resolve([]),
  ]);
  if (format === "csv") {
    if (
      Number.isInteger(month) &&
      Number.isInteger(year) &&
      month >= 1 &&
      month <= 12 &&
      year >= 2000 &&
      year <= 9999
    ) {
      const slipRes = await query(
        `
          SELECT
            p.id,
            p.employee_id,
            COALESCE(u.full_name, '') AS employee_name,
            COALESCE(u.email, '') AS employee_email,
            p.month,
            p.year,
            p.gross_monthly,
            p.total_deductions,
            p.net_salary,
            p.generated_at
          FROM payslips p
          JOIN users u ON u.id = p.employee_id
          WHERE p.month = $1 AND p.year = $2
          ORDER BY LOWER(u.full_name) ASC, p.employee_id ASC
        `,
        [month, year],
      );
      const csv = toCsv(
        (slipRes.rows || []).map((row: any) => ({
          payslip_id: Number(row.id),
          employee_id: Number(row.employee_id),
          employee_name: String(row.employee_name || ""),
          employee_email: String(row.employee_email || ""),
          month: Number(row.month),
          year: Number(row.year),
          gross_monthly: Number(row.gross_monthly || 0),
          total_deductions: Number(row.total_deductions || 0),
          net_salary: Number(row.net_salary || 0),
          generated_at: row.generated_at ? new Date(row.generated_at).toISOString() : "",
        })),
      );
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="payroll-${year}-${String(month).padStart(2, "0")}.csv"`,
        },
      });
    }
    const csv = toCsv(
      runs.map((run: any) => ({
        id: Number(run.id),
        month: Number(run.month),
        year: Number(run.year),
        status: String(run.status),
        generated_at: run.generated_at
          ? new Date(run.generated_at).toISOString()
          : "",
        approved_at: run.approved_at
          ? new Date(run.approved_at).toISOString()
          : "",
      })),
    );
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="payroll-runs.csv"',
      },
    });
  }
  return NextResponse.json({ runs, history });
}

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("payroll.run");
    if (!auth.ok)
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    const body = (await request.json().catch(() => null)) as {
      month?: number;
      year?: number;
      status?: "draft" | "generated";
      notes?: string | null;
    } | null;
    if (!body)
      return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
    const month = Number(body.month);
    const year = Number(body.year);
    if (
      !Number.isInteger(month) ||
      !Number.isInteger(year) ||
      !(month >= 1 && month <= 12) ||
      !(year >= 2000 && year <= 9999) ||
      !["draft", "generated"].includes(body.status || "generated")
    ) {
      return NextResponse.json(
        { error: "Valid month and year are required." },
        { status: 400 },
      );
    }
    const id = await createOrUpdatePayrollRun({
      month,
      year,
      status: body.status || "generated",
      notes: body.notes || null,
      actorUserId: auth.access.user_id,
    });
    return NextResponse.json({
      id,
      operation_status: "success",
      user_message: "Payroll run generated.",
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to generate payroll run.";
    const code =
      typeof error === "object" && error && "code" in error
        ? String((error as { code?: unknown }).code || "")
        : "";
    return NextResponse.json(
      {
        operation_status: code === "PAYROLL_LOCKED" ? "blocked" : "error",
        error: message,
        user_message: message,
        hint:
          code === "PAYROLL_LOCKED"
            ? "Unlock the payroll month to regenerate."
            : undefined,
      },
      { status: code === "PAYROLL_LOCKED" ? 409 : 500 },
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requirePermission("payroll.approve");
    if (!auth.ok)
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    const body = (await request.json().catch(() => null)) as {
      id?: number;
      action?: "approve" | "lock" | "unlock";
      reason?: string;
    } | null;
    if (!body || !Number(body.id))
      return NextResponse.json(
        { error: "Payroll run id is required." },
        { status: 400 },
      );
    if (
      body.action !== "approve" &&
      body.action !== "lock" &&
      body.action !== "unlock"
    ) {
      return NextResponse.json(
        { error: "Supported actions are approve, lock, and unlock." },
        { status: 400 },
      );
    }
    if (body.action === "approve") {
      await approvePayrollRun(Number(body.id), auth.access.user_id);
      return NextResponse.json({
        operation_status: "success",
        user_message: "Payroll run approved.",
      });
    }
    if (body.action === "unlock") {
      if (
        auth.access.role !== "admin" &&
        auth.access.role !== "workspace_owner"
      ) {
        return NextResponse.json(
          {
            operation_status: "blocked",
            error: "Only admin can unlock payroll months.",
            user_message: "Only admin can unlock payroll months.",
          },
          { status: 403 },
        );
      }
      const reason = String(body.reason || "").trim();
      if (!reason) {
        return NextResponse.json(
          {
            operation_status: "blocked",
            error: "Unlock reason is required.",
            user_message: "Unlock reason is required.",
          },
          { status: 400 },
        );
      }
      await unlockPayrollRun(Number(body.id), auth.access.user_id, reason);
      return NextResponse.json({
        operation_status: "success",
        user_message: "Payroll run unlocked.",
      });
    }
    await lockPayrollRun(Number(body.id), auth.access.user_id);
    return NextResponse.json({
      operation_status: "success",
      user_message: "Payroll run locked.",
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Payroll action failed.";
    const code =
      typeof error === "object" && error && "code" in error
        ? String((error as { code?: unknown }).code || "")
        : "";
    const blockedCodes = new Set([
      "PAYROLL_LOCKED",
      "MAKER_CHECKER_BLOCKED",
      "PAYROLL_NOT_APPROVED",
      "PAYROLL_NOT_GENERATED",
      "PAYROLL_EMPTY",
      "PAYROLL_NOT_FOUND",
    ]);
    return NextResponse.json(
      {
        operation_status: blockedCodes.has(code) ? "blocked" : "error",
        error: message,
        user_message: message,
      },
      { status: blockedCodes.has(code) ? 409 : 500 },
    );
  }
}
