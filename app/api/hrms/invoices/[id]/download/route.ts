import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireAdmin } from "@/lib/rbac";
import { buildInvoiceFilename } from "@/lib/hrms/clientInvoices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "Invalid invoice id." }, { status: 400 });
  }
  const inline = new URL(request.url).searchParams.get("inline") === "1";

  try {
    const res = await query(
      `SELECT i.invoice_number, i.billing_year, i.billing_month, i.pdf_blob, p.full_name
       FROM hrms_client_invoices i
       JOIN hrms_invoice_profiles p ON p.id = i.profile_id
       WHERE i.id = $1 LIMIT 1`,
      [id],
    );
    if (!res.rowCount) {
      return NextResponse.json({ error: "Invoice not found." }, { status: 404 });
    }
    const row = res.rows[0];
    const pdf = Buffer.from(row.pdf_blob);
    const filename = buildInvoiceFilename(
      String(row.invoice_number || "invoice"),
      String(row.full_name || "employee"),
      Number(row.billing_year),
      Number(row.billing_month),
    );
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("GET /api/hrms/invoices/[id]/download", err);
    return NextResponse.json({ error: "Failed to download invoice PDF." }, { status: 500 });
  }
}
