import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { canAccessSalaryEmployee } from "@/lib/salary/access";
import { ensurePayslipPdf } from "@/lib/salary/payslipPdf";
import { sendEmailMessage } from "@/lib/sendEmail";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requirePermission("salary.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const payslipId = Number(params.id);
  if (!Number.isFinite(payslipId) || payslipId <= 0) {
    return NextResponse.json({ error: "Invalid payslip id." }, { status: 400 });
  }

  try {
    const result = await ensurePayslipPdf(payslipId, (employeeId) =>
      canAccessSalaryEmployee(auth.access, employeeId),
    );
    if (result.status === "not_found") return NextResponse.json({ error: "Payslip not found." }, { status: 404 });
    if (result.status === "forbidden") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const toEmail = String(result.row.employee_email || "").trim();
    if (!toEmail || !toEmail.includes("@")) {
      return NextResponse.json({ error: "Employee does not have a valid email address on file." }, { status: 400 });
    }

    const employeeName = String(result.row.full_name || "Employee");
    const subject = `Payslip — ${result.monthLabel}`;
    const bodyText = [
      `Hi ${employeeName},`,
      "",
      `Please find attached your payslip PDF for ${result.monthLabel}.`,
      "",
      "Regards,",
      "Aasthix HR & Payroll",
    ].join("\n");

    const sent = await sendEmailMessage({
      to: [toEmail],
      subject,
      text: bodyText,
      attachments: [
        {
          filename: result.filename,
          content: result.pdfBuffer,
          contentType: "application/pdf",
        },
      ],
    });

    if (!sent.sent) {
      const errorMessage = sent.detail || "Could not send payslip email.";
      return NextResponse.json(
        {
          error: errorMessage,
          operation_status: "error",
          user_message: errorMessage,
        },
        { status: sent.reason === "email_not_configured" ? 503 : 502 },
      );
    }

    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.payslip.emailed",
      metadata: {
        payslip_id: payslipId,
        employee_id: result.employeeId,
        month: Number(result.row.month),
        year: Number(result.row.year),
        recipient_email: toEmail,
        filename: result.filename,
      },
    });

    return NextResponse.json({
      ok: true,
      sentTo: toEmail,
      filename: result.filename,
      operation_status: "success",
      user_message: `Payslip PDF emailed to ${toEmail}.`,
    });
  } catch (error) {
    console.error("POST /api/payslips/[id]/email", error);
    return NextResponse.json(
      {
        error: "Failed to email payslip PDF.",
        operation_status: "error",
        user_message: "Failed to email payslip PDF.",
      },
      { status: 500 },
    );
  }
}
