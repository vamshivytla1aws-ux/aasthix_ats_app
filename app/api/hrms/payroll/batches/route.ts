import { NextResponse } from "next/server";
import JSZip from "jszip";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import type { CtcPayslipRequest } from "@/lib/salary/ctcPayslip";
import { generatePayslipForAccess } from "@/lib/salary/generatePayslip";
import {
  fingerprint,
  payrollTransaction,
  requireUnlocked,
} from "@/lib/salary/ctcService";
import { getPayrollQueue, queuePayrollItem } from "@/lib/salary/payrollQueue";
import { toCsv } from "@/lib/hrms/csv";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requirePermission("payroll.run");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (
    auth.access.role === "employee" ||
    !auth.access.permissions["salary.manage"]
  )
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const params = new URL(request.url).searchParams,
    id = Number(params.get("id") || 0);
  const isAdminOrHr =
    auth.access.role === "admin" ||
    auth.access.role === "workspace_owner" ||
    auth.access.role === "hr";
  if (!id) {
    const batches = isAdminOrHr
      ? await query(
          "SELECT b.*, (SELECT count(*) FROM hrms_payroll_batch_items i WHERE i.batch_id=b.id AND i.status='success') AS completed,(SELECT count(*) FROM hrms_payroll_batch_items i WHERE i.batch_id=b.id) AS total FROM hrms_payroll_batches b ORDER BY id DESC LIMIT 30",
          [],
        )
      : await query(
          "SELECT b.*, (SELECT count(*) FROM hrms_payroll_batch_items i WHERE i.batch_id=b.id AND i.status='success') AS completed,(SELECT count(*) FROM hrms_payroll_batch_items i WHERE i.batch_id=b.id) AS total FROM hrms_payroll_batches b WHERE actor_id=$1 ORDER BY id DESC LIMIT 30",
          [auth.access.user_id],
        );
    return NextResponse.json({ batches: batches.rows });
  }
  const batch = (
    isAdminOrHr
      ? await query("SELECT * FROM hrms_payroll_batches WHERE id=$1", [id])
      : await query("SELECT * FROM hrms_payroll_batches WHERE id=$1 AND actor_id=$2", [id, auth.access.user_id])
  ).rows[0];
  if (!batch)
    return NextResponse.json({ error: "Batch not found." }, { status: 404 });
  const items = (
    await query(
      "SELECT i.*,u.full_name FROM hrms_payroll_batch_items i JOIN users u ON u.id=i.employee_id WHERE batch_id=$1 ORDER BY i.id",
      [id],
    )
  ).rows.map((i) => ({
    ...i,
    full_name:
      i.result_snapshot?.employee_snapshot?.employeeName || i.full_name,
    gross_monthly: i.result_snapshot?.gross_monthly,
    total_deductions: i.result_snapshot?.total_deductions,
    net_salary: i.result_snapshot?.net_salary,
  }));
  for (const item of items)
    if (!(await canAccessSalaryEmployee(auth.access, Number(item.employee_id))))
      return NextResponse.json(
        { error: "Employee access changed." },
        { status: 403 },
      );
  if (params.get("export") === "zip") {
    const zip = new JSZip();
    for (const item of items.filter(
      (i) => i.status === "success" && i.pdf_blob,
    ))
      zip.file(
        `employee-${item.employee_id}-${batch.year}-${batch.month}.pdf`,
        item.pdf_blob,
      );
    return new NextResponse(
      new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })),
      {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="payroll-${id}.zip"`,
          "Cache-Control": "private, no-store",
        },
      },
    );
  }
  if (params.get("export") === "csv")
    return new NextResponse(
      toCsv(
        items.map((i) => ({
          EmployeeId: i.employee_id,
          Employee: String(i.full_name || ""),
          Status: i.status,
          Gross: i.gross_monthly ?? "",
          Deductions: i.total_deductions ?? "",
          Net: i.net_salary ?? "",
          PaidDays: i.result_snapshot?.paid_days ?? "",
          UnpaidDays: i.result_snapshot?.lop_days ?? "",
          Error: String(i.error || ""),
        })),
      ),
      {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="payroll-${id}.csv"`,
          "Cache-Control": "private, no-store",
        },
      },
    );
  return NextResponse.json(
    { batch, items: items.map(({ pdf_blob, ...i }) => i) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(request: Request) {
  const auth = await requirePermission("payroll.run");
  if (!auth.ok)
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (
    auth.access.role === "employee" ||
    !auth.access.permissions["salary.manage"]
  )
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const body = await request.json();
    if (body.action === "retry") {
      const canSeeAllBatches =
        auth.access.role === "admin" ||
        auth.access.role === "workspace_owner" ||
        auth.access.role === "hr";
      const row = (
        canSeeAllBatches
          ? await query("SELECT i.* FROM hrms_payroll_batch_items i WHERE i.id=$1", [body.itemId])
          : await query(
              "SELECT i.* FROM hrms_payroll_batch_items i JOIN hrms_payroll_batches b ON b.id=i.batch_id WHERE i.id=$1 AND b.actor_id=$2",
              [body.itemId, auth.access.user_id],
            )
      ).rows[0];
      const isStuckQueued =
        row?.status === "queued" &&
        row?.updated_at &&
        Date.now() - new Date(row.updated_at).getTime() > 5 * 60_000;
      if (!row || (row.status !== "failed" && !isStuckQueued))
        throw new Error("Choose a failed employee item or a queued item stuck for over 5 minutes.");
      if (
        !(await canAccessSalaryEmployee(auth.access, Number(row.employee_id)))
      )
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      await queuePayrollItem(Number(row.id), Number(row.attempts) + 1);
      await query(
        "UPDATE hrms_payroll_batch_items SET status='queued',updated_at=NOW() WHERE id=$1 AND status IN ('failed','queued')",
        [row.id],
      );
      return NextResponse.json({ queued: true });
    }
    if (
      !Array.isArray(body.items) ||
      !body.items.length ||
      body.items.length > 500 ||
      new Set(body.items.map((i: CtcPayslipRequest) => i.employeeId)).size !==
        body.items.length
    )
      throw new Error("Select between 1 and 500 different employees.");
    const results: Array<{
      employeeId: number;
      ready: boolean;
      previewHash?: string;
      error?: string;
      calculation?: unknown;
    }> = [];
    for (const item of body.items) {
      if (item.daysConfirmed !== true)
        throw new Error("Confirm payable days for every selected employee.");
      const response = await generatePayslipForAccess(
        new Request("http://payroll.internal/preview", {
          method: "POST",
          body: JSON.stringify({
            ...item,
            month: body.month,
            year: body.year,
            preview: true,
            previewHash: undefined,
          }),
        }),
        auth.access,
      );
      const result = await response.json();
      results.push({
        employeeId: item.employeeId,
        ...result,
        ready: response.ok,
      });
    }
    if (body.action === "preview") return NextResponse.json({ items: results });
    if (body.action !== "generate" || results.some((r) => !r.ready))
      throw new Error(
        "Review and correct every selected employee before generation.",
      );
    if (
      body.items.some(
        (item: CtcPayslipRequest, index: number) =>
          item.previewHash !== results[index].previewHash,
      )
    )
      throw new Error(
        "Payroll inputs changed. Preview selected employees again.",
      );
    if (
      typeof body.retryKey !== "string" ||
      body.retryKey.length < 16 ||
      body.retryKey.length > 100
    )
      throw new Error("A payroll retry key is required.");
    await getPayrollQueue().waitUntilReady();
    const requestHash = fingerprint({
      month: body.month,
      year: body.year,
      items: body.items,
    });
    const batch = await payrollTransaction(async (db) => {
      await requireUnlocked(
        `${body.year}-${String(body.month).padStart(2, "0")}`,
        db,
      );
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        body.retryKey,
      ]);
      const prior = (
        await db.query(
          "SELECT * FROM hrms_payroll_batches WHERE retry_key=$1",
          [body.retryKey],
        )
      ).rows[0];
      if (prior) {
        if (
          prior.request_hash !== requestHash ||
          Number(prior.actor_id) !== auth.access.user_id
        )
          throw new Error("Retry key has different payroll inputs.");
        return prior;
      }
      const b = (
        await db.query(
          "INSERT INTO hrms_payroll_batches(month,year,actor_id,retry_key,request_hash) VALUES($1,$2,$3,$4,$5) RETURNING *",
          [
            body.month,
            body.year,
            auth.access.user_id,
            body.retryKey,
            requestHash,
          ],
        )
      ).rows[0];
      for (const item of body.items)
        await db.query(
          "INSERT INTO hrms_payroll_batch_items(batch_id,employee_id,input,preview_hash) VALUES($1,$2,$3::jsonb,$4)",
          [b.id, item.employeeId, JSON.stringify(item), item.previewHash],
        );
      return b;
    });
    const items = (
      await query(
        "SELECT id,attempts FROM hrms_payroll_batch_items WHERE batch_id=$1 AND status<>'success'",
        [batch.id],
      )
    ).rows;
    for (const item of items)
      await queuePayrollItem(Number(item.id), Number(item.attempts));
    return NextResponse.json({ batchId: Number(batch.id) });
  } catch (e) {
    return NextResponse.json(
      {
        error:
          e instanceof Error ? e.message : "Unable to process payroll batch.",
      },
      { status: 409 },
    );
  }
}
