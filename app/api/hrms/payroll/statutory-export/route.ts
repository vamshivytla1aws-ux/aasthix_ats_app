import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { toCsv } from "@/lib/hrms/csv";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXPORT_TYPES = new Set(["pf_ecr", "esic", "pt", "register"]);

export async function GET(request: Request) {
  const auth = await requirePermission("payroll.run");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const allowed =
    auth.access.role === "admin" ||
    auth.access.role === "workspace_owner" ||
    auth.access.permissions["salary.manage"] === true ||
    auth.access.permissions["payroll.approve"] === true;
  if (!allowed) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const url = new URL(request.url);
  const type = String(url.searchParams.get("type") || "register").toLowerCase();
  const month = Number(url.searchParams.get("month") || 0);
  const year = Number(url.searchParams.get("year") || 0);
  if (!EXPORT_TYPES.has(type)) {
    return NextResponse.json({ error: "Supported export types: pf_ecr, esic, pt, register." }, { status: 400 });
  }
  if (!Number.isInteger(month) || !Number.isInteger(year) || month < 1 || month > 12 || year < 2000 || year > 9999) {
    return NextResponse.json({ error: "Valid month (1-12) and year are required." }, { status: 400 });
  }

  try {
    const runRes = await query(`SELECT status FROM payroll_runs WHERE month = $1 AND year = $2 LIMIT 1`, [month, year]);
    const runStatus = String(runRes.rows[0]?.status || "draft");
    if (type !== "register" && runStatus !== "approved" && runStatus !== "locked") {
      return NextResponse.json(
        { error: `Statutory ${type.toUpperCase()} export requires an approved or locked payroll run (current: ${runStatus}).` },
        { status: 409 },
      );
    }

    const res = await query(
      `SELECT
         p.id AS payslip_id,
         p.employee_id,
         COALESCE(u.employee_code, s.employee_code, '') AS employee_code,
         COALESCE(u.full_name, '') AS employee_name,
         COALESCE(u.department, s.department, '') AS department,
         COALESCE(NULLIF(to_jsonb(u)->'payslip_details'->>'uanNumber', ''), NULLIF(s.uan_number, ''), '') AS uan,
         COALESCE(NULLIF(to_jsonb(u)->'payslip_details'->>'pfNumber', ''), NULLIF(s.pf_number, ''), '') AS pf_number,
         COALESCE(NULLIF(to_jsonb(u)->'payslip_details'->>'pan', ''), NULLIF(s.pan, ''), '') AS pan,
         p.paid_days,
         p.lop_days,
         p.gross_monthly,
         p.total_deductions,
         p.net_salary,
         COALESCE((SELECT SUM(li.amount_for_month) FROM payslip_line_items li WHERE li.payslip_id = p.id AND li.item_class = 'earning' AND LOWER(li.name) LIKE '%basic%'), 0) AS basic_monthly,
         COALESCE((SELECT SUM(li.amount_for_month) FROM payslip_line_items li WHERE li.payslip_id = p.id AND li.item_class = 'deduction' AND LOWER(li.name) LIKE '%pf%'), 0) AS employee_pf,
         COALESCE((SELECT SUM(li.amount_for_month) FROM payslip_line_items li WHERE li.payslip_id = p.id AND li.item_class = 'deduction' AND (LOWER(li.name) LIKE '%esi%' OR LOWER(li.name) LIKE '%esic%')), 0) AS employee_esi,
         COALESCE((SELECT SUM(li.amount_for_month) FROM payslip_line_items li WHERE li.payslip_id = p.id AND li.item_class = 'deduction' AND (LOWER(li.name) LIKE '%professional tax%' OR LOWER(li.name) = 'pt')), 0) AS pt_amount,
         COALESCE((SELECT SUM(li.amount_for_month) FROM payslip_line_items li WHERE li.payslip_id = p.id AND li.item_class = 'deduction' AND LOWER(li.name) LIKE '%tds%'), 0) AS tds_amount
       FROM payslips p
       JOIN users u ON u.id = p.employee_id
       LEFT JOIN salary_structures s ON s.id = p.salary_structure_id
       WHERE p.month = $1 AND p.year = $2
       ORDER BY LOWER(u.full_name) ASC, p.employee_id ASC`,
      [month, year],
    );

    const period = `${year}-${String(month).padStart(2, "0")}`;
    let rows: Array<Record<string, string | number>> = [];
    if (type === "pf_ecr") {
      rows = res.rows.map((r: any) => {
        const gross = Number(r.gross_monthly || 0);
        const basic = Number(r.basic_monthly || 0);
        const epfBase = basic > 0 ? basic : gross;
        const epfWages = Math.min(15000, Math.round(epfBase));
        const eePf = Number(r.employee_pf || 0);
        const eps = eePf > 0 ? Math.round(epfWages * 0.0833) : 0;
        const epfDiff = eePf > 0 ? Math.max(0, Math.round(eePf) - eps) : 0;
        return {
          UAN: String(r.uan || ""),
          Member_Name: String(r.employee_name || ""),
          Gross_Wages: Math.round(gross),
          EPF_Wages: eePf > 0 ? epfWages : 0,
          EPS_Wages: eePf > 0 ? epfWages : 0,
          EDLI_Wages: eePf > 0 ? epfWages : 0,
          EPF_Contribution_EE: Math.round(eePf),
          EPS_Contribution_ER: eps,
          EPF_EPS_Diff_ER: epfDiff,
          NCP_Days: Math.max(0, Math.round(Number(r.lop_days || 0))),
          Refund_Advances: 0,
          Status: eePf > 0 && !String(r.uan || "").trim() ? "MISSING_UAN" : "OK",
        };
      });
    } else if (type === "esic") {
      rows = res.rows
        .filter((r: any) => Number(r.gross_monthly || 0) <= 21000 || Number(r.employee_esi || 0) > 0)
        .map((r: any) => {
          const gross = Number(r.gross_monthly || 0);
          return {
            Employee_Code: String(r.employee_code || ""),
            Employee_Name: String(r.employee_name || ""),
            Days_Worked: Number(r.paid_days || 0),
            Total_Monthly_Wages: gross.toFixed(2),
            Employee_ESIC_0_75pct: Number(r.employee_esi || 0).toFixed(2),
            Employer_ESIC_3_25pct: (Math.ceil(gross * 0.0325)).toFixed(2),
          };
        });
    } else if (type === "pt") {
      rows = res.rows.map((r: any) => ({
        Employee_Code: String(r.employee_code || ""),
        Employee_Name: String(r.employee_name || ""),
        Department: String(r.department || ""),
        Gross_Monthly: Number(r.gross_monthly || 0).toFixed(2),
        Professional_Tax_INR: Number(r.pt_amount || 0).toFixed(2),
      }));
    } else {
      rows = res.rows.map((r: any) => ({
        Payslip_ID: Number(r.payslip_id),
        Employee_Code: String(r.employee_code || ""),
        Employee_Name: String(r.employee_name || ""),
        Department: String(r.department || ""),
        PAN: String(r.pan || ""),
        UAN: String(r.uan || ""),
        Paid_Days: Number(r.paid_days || 0),
        LOP_Days: Number(r.lop_days || 0),
        Gross_Monthly: Number(r.gross_monthly || 0).toFixed(2),
        Employee_PF: Number(r.employee_pf || 0).toFixed(2),
        Employee_ESIC: Number(r.employee_esi || 0).toFixed(2),
        PT: Number(r.pt_amount || 0).toFixed(2),
        TDS: Number(r.tds_amount || 0).toFixed(2),
        Total_Deductions: Number(r.total_deductions || 0).toFixed(2),
        Net_Salary: Number(r.net_salary || 0).toFixed(2),
        Run_Status: runStatus,
      }));
    }

    const csv = rows.length ? toCsv(rows) : "Status\nNo matching payroll records";
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: `hrms.payroll.statutory_export.${type}`,
      metadata: { month, year, row_count: rows.length, run_status: runStatus },
    });
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="payroll-${type}-${period}.csv"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("GET /api/hrms/payroll/statutory-export", error);
    return NextResponse.json({ error: "Failed to build statutory export." }, { status: 500 });
  }
}
