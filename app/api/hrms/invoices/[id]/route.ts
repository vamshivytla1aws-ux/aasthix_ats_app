import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireAdmin } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "Invalid invoice id." }, { status: 400 });
  }

  try {
    const del = await query(
      `DELETE FROM hrms_client_invoices WHERE id = $1 RETURNING id, invoice_number, billing_month, billing_year`,
      [id],
    );
    if (!del.rowCount) {
      return NextResponse.json({ error: "Invoice not found." }, { status: 404 });
    }
    const row = del.rows[0];
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.client_invoice.deleted",
      metadata: {
        invoice_id: Number(row.id),
        invoice_number: row.invoice_number,
        billing_month: Number(row.billing_month),
        billing_year: Number(row.billing_year),
      },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/hrms/invoices/[id]", err);
    return NextResponse.json({ error: "Failed to delete invoice." }, { status: 500 });
  }
}
