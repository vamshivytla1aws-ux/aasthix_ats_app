import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requireAdmin } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

const partySchema = z.object({
  name: z.string().trim().min(1).max(160),
  addressLines: z.array(z.string().trim().max(160)).min(1).max(6),
  gstin: z.string().trim().max(30).optional().default(""),
  stateName: z.string().trim().max(60).optional().default(""),
  stateCode: z.string().trim().max(10).optional().default(""),
});

const createSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  role_label: z.string().trim().min(1).max(120).default("SDE II"),
  date_of_joining: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().or(z.literal("")),
  monthly_billing_inr: z.coerce.number().positive().max(100_000_000),
  hsn_sac: z.string().trim().min(4).max(20).optional().default("998512"),
  gst_rate_percent: z.coerce.number().min(0).max(28).optional().default(18),
  seller: partySchema.optional(),
  consignee: partySchema.optional(),
  buyer: partySchema.optional(),
  bank_name: z.string().trim().max(120).nullable().optional(),
  account_holder_name: z.string().trim().max(120).nullable().optional(),
  account_number: z.string().trim().max(40).nullable().optional(),
  ifsc_code: z.string().trim().max(20).nullable().optional(),
  branch_name: z.string().trim().max(120).nullable().optional(),
  pan: z.string().trim().max(20).nullable().optional(),
  uan_number: z.string().trim().max(25).nullable().optional(),
});

const patchSchema = createSchema.partial().extend({
  id: z.coerce.number().int().positive(),
  is_active: z.boolean().optional(),
});

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid invoice profile details." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const d = parsed.data;
  try {
    const ins = await query(
      `INSERT INTO hrms_invoice_profiles (
         full_name, role_label, date_of_joining, monthly_billing_inr, hsn_sac, gst_rate_percent,
         seller_name, seller_address_lines, seller_gstin, seller_state_name, seller_state_code,
         consignee_name, consignee_address_lines, consignee_gstin, consignee_state_name, consignee_state_code,
         buyer_name, buyer_address_lines, buyer_gstin, buyer_state_name, buyer_state_code,
         bank_name, account_holder_name, account_number, ifsc_code, branch_name, pan, uan_number, created_by_user_id
       ) VALUES (
         $1, $2, NULLIF($3, '')::date, $4, $5, $6,
         COALESCE($7, 'AASTHIX TALENT PRIVATE LIMITED'),
         COALESCE($8::jsonb, '["1st Floor, Unit No.114, Manjeera Trinity Corporate, 3rd phase","KPHB, Beside lulu hyper market, Kukatpally, Hyderabad,","Medchal Malkajgiri, Telangana, 500072"]'::jsonb),
         COALESCE($9, '36ABBCA5373P1Z7'), COALESCE($10, 'Telangana'), COALESCE($11, '36'),
         COALESCE($12, 'QUAZYNIX TECH PRIVATE LIMITED'),
         COALESCE($13::jsonb, '["471, 3rd Stage, 3rd Block, Basaveshwara Nagar,","Bengaluru, Karnataka, 560079"]'::jsonb),
         COALESCE($14, '29AABCQ0246N1Z6'), COALESCE($15, 'Karnataka'), COALESCE($16, '29'),
         COALESCE($17, 'QUAZYNIX TECH PRIVATE LIMITED'),
         COALESCE($18::jsonb, '["BHIVE WORKSPACE HSR 27TH MAIN, NEAR","POWER STATION, 2ND SE, ITI LAYOUT, 7TH","SECTOR, KARNATAKA 560102"]'::jsonb),
         COALESCE($19, '29AABCQ0246N1Z6'), COALESCE($20, 'Karnataka'), COALESCE($21, '29'),
         $22, $23, $24, $25, $26, $27, $28, $29
       ) RETURNING id, full_name`,
      [
        d.full_name, d.role_label, d.date_of_joining || "", d.monthly_billing_inr, d.hsn_sac, d.gst_rate_percent,
        d.seller?.name ?? null, d.seller ? JSON.stringify(d.seller.addressLines) : null,
        d.seller?.gstin ?? null, d.seller?.stateName ?? null, d.seller?.stateCode ?? null,
        d.consignee?.name ?? null, d.consignee ? JSON.stringify(d.consignee.addressLines) : null,
        d.consignee?.gstin ?? null, d.consignee?.stateName ?? null, d.consignee?.stateCode ?? null,
        d.buyer?.name ?? null, d.buyer ? JSON.stringify(d.buyer.addressLines) : null,
        d.buyer?.gstin ?? null, d.buyer?.stateName ?? null, d.buyer?.stateCode ?? null,
        d.bank_name?.trim() || null,
        d.account_holder_name?.trim() || null,
        d.account_number?.trim() || null,
        d.ifsc_code?.trim().toUpperCase() || null,
        d.branch_name?.trim() || null,
        d.pan?.trim().toUpperCase() || null,
        d.uan_number?.trim() || null,
        auth.access.user_id,
      ],
    );
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.invoice_profile.created",
      metadata: { profile_id: Number(ins.rows[0].id), full_name: d.full_name },
    });
    return NextResponse.json({ id: Number(ins.rows[0].id) }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (err: any) {
    if (err?.code === "23505") {
      return NextResponse.json({ error: "An invoice profile with this name already exists." }, { status: 409, headers: NO_STORE_HEADERS });
    }
    console.error("POST /api/hrms/invoices/profiles", err);
    return NextResponse.json({ error: "Failed to create invoice profile." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid profile update payload." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const d = parsed.data;
  const sets: string[] = ["updated_at = NOW()"];
  const vals: unknown[] = [d.id];
  const add = (col: string, val: unknown, cast = "") => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}${cast}`);
  };

  if (d.full_name !== undefined) add("full_name", d.full_name);
  if (d.role_label !== undefined) add("role_label", d.role_label);
  if (d.date_of_joining !== undefined) add("date_of_joining", d.date_of_joining || null, "::date");
  if (d.monthly_billing_inr !== undefined) add("monthly_billing_inr", d.monthly_billing_inr);
  if (d.hsn_sac !== undefined) add("hsn_sac", d.hsn_sac);
  if (d.gst_rate_percent !== undefined) add("gst_rate_percent", d.gst_rate_percent);
  if (d.is_active !== undefined) add("is_active", d.is_active);
  if (d.seller) {
    add("seller_name", d.seller.name);
    add("seller_address_lines", JSON.stringify(d.seller.addressLines), "::jsonb");
    add("seller_gstin", d.seller.gstin);
    add("seller_state_name", d.seller.stateName);
    add("seller_state_code", d.seller.stateCode);
  }
  if (d.consignee) {
    add("consignee_name", d.consignee.name);
    add("consignee_address_lines", JSON.stringify(d.consignee.addressLines), "::jsonb");
    add("consignee_gstin", d.consignee.gstin);
    add("consignee_state_name", d.consignee.stateName);
    add("consignee_state_code", d.consignee.stateCode);
  }
  if (d.buyer) {
    add("buyer_name", d.buyer.name);
    add("buyer_address_lines", JSON.stringify(d.buyer.addressLines), "::jsonb");
    add("buyer_gstin", d.buyer.gstin);
    add("buyer_state_name", d.buyer.stateName);
    add("buyer_state_code", d.buyer.stateCode);
  }
  if (d.bank_name !== undefined) add("bank_name", d.bank_name?.trim() || null);
  if (d.account_holder_name !== undefined) add("account_holder_name", d.account_holder_name?.trim() || null);
  // Only overwrite sensitive identifiers when non-empty string supplied (or explicit null to clear)
  if (d.account_number !== undefined && d.account_number !== "") add("account_number", d.account_number ? d.account_number.trim() : null);
  if (d.ifsc_code !== undefined) add("ifsc_code", d.ifsc_code?.trim().toUpperCase() || null);
  if (d.branch_name !== undefined) add("branch_name", d.branch_name?.trim() || null);
  if (d.pan !== undefined && d.pan !== "") add("pan", d.pan ? d.pan.trim().toUpperCase() : null);
  if (d.uan_number !== undefined && d.uan_number !== "") add("uan_number", d.uan_number ? d.uan_number.trim() : null);

  try {
    const upd = await query(
      `UPDATE hrms_invoice_profiles SET ${sets.join(", ")} WHERE id = $1 RETURNING id`,
      vals,
    );
    if (!upd.rowCount) {
      return NextResponse.json({ error: "Invoice profile not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.invoice_profile.updated",
      metadata: { profile_id: d.id, fields: Object.keys(d).filter((k) => k !== "id" && k !== "account_number" && k !== "pan" && k !== "uan_number") },
    });
    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (err: any) {
    if (err?.code === "23505") {
      return NextResponse.json({ error: "Another profile already uses that name." }, { status: 409, headers: NO_STORE_HEADERS });
    }
    console.error("PATCH /api/hrms/invoices/profiles", err);
    return NextResponse.json({ error: "Failed to update invoice profile." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
