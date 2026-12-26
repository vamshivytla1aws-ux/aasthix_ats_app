import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { getOfferBrandSettings, isValidJpegSignature, isValidPngSignature } from "@/lib/offers/branding";
import { normalizeSignaturePng } from "@/lib/offers/signatureImage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_SIG_BYTES = 500 * 1024;

const textSchema = z.object({
  company_name: z.string().trim().min(2).max(160).optional(),
  tagline: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(60).optional(),
  email: z.string().trim().max(160).optional(),
  website: z.string().trim().max(160).optional(),
  address_line_1: z.string().trim().max(240).optional(),
  address_line_2: z.string().trim().max(240).optional(),
  default_signatory_name: z.string().trim().max(120).optional(),
  default_signatory_title: z.string().trim().max(120).optional(),
  clear_signature: z.boolean().optional(),
});

export async function GET() {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const brand = await getOfferBrandSettings(false);
  return NextResponse.json({ branding: brand }, { headers: NO_STORE });
}

export async function PATCH(request: Request) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    const file = form?.get("signature");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Attach a PNG or JPG signature image." }, { status: 400, headers: NO_STORE });
    }
    if (file.size > MAX_SIG_BYTES) {
      return NextResponse.json({ error: "Signature image must be 500 KB or smaller." }, { status: 400, headers: NO_STORE });
    }
    const rawBuf = Buffer.from(await file.arrayBuffer());
    const mime = isValidPngSignature(rawBuf) ? "image/png" : isValidJpegSignature(rawBuf) ? "image/jpeg" : null;
    if (!mime) {
      return NextResponse.json({ error: "Only valid PNG or JPEG image files are allowed." }, { status: 400, headers: NO_STORE });
    }
    const buf = mime === "image/png" ? normalizeSignaturePng(rawBuf) : rawBuf;
    await query(
      `UPDATE offer_brand_settings
       SET signature_image_blob = $1, signature_image_mime = $2, updated_by_user_id = $3, updated_at = NOW()
       WHERE id = 1`,
      [buf, mime, auth.access.user_id]
    );
    await writeAuditLog({ actorUserId: auth.access.user_id, action: "offer_branding.signature_uploaded", metadata: { size: buf.length, mime } }).catch(() => {});
    return NextResponse.json({ branding: await getOfferBrandSettings(false) }, { headers: NO_STORE });
  }

  const parsed = textSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid letterhead settings." }, { status: 400, headers: NO_STORE });
  }
  const body = parsed.data;
  const sets: string[] = [];
  const params: unknown[] = [];
  const push = (col: string, val: unknown) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };
  if (body.company_name !== undefined) push("company_name", body.company_name);
  if (body.tagline !== undefined) push("tagline", body.tagline);
  if (body.phone !== undefined) push("phone", body.phone);
  if (body.email !== undefined) push("email", body.email);
  if (body.website !== undefined) push("website", body.website);
  if (body.address_line_1 !== undefined) push("address_line_1", body.address_line_1);
  if (body.address_line_2 !== undefined) push("address_line_2", body.address_line_2);
  if (body.default_signatory_name !== undefined) push("default_signatory_name", body.default_signatory_name);
  if (body.default_signatory_title !== undefined) push("default_signatory_title", body.default_signatory_title);
  if (body.clear_signature) {
    sets.push("signature_image_blob = NULL", "signature_image_mime = NULL");
  }
  if (sets.length === 0) {
    return NextResponse.json({ error: "No changes submitted." }, { status: 400, headers: NO_STORE });
  }
  params.push(auth.access.user_id);
  sets.push(`updated_by_user_id = $${params.length}`, "updated_at = NOW()");

  await query(`UPDATE offer_brand_settings SET ${sets.join(", ")} WHERE id = 1`, params);
  await writeAuditLog({ actorUserId: auth.access.user_id, action: "offer_branding.updated", metadata: {} }).catch(() => {});
  return NextResponse.json({ branding: await getOfferBrandSettings(false) }, { headers: NO_STORE });
}
