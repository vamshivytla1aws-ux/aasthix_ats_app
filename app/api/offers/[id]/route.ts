import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { getOfferWithDetails, recordOfferEvent } from "@/lib/offers/service";
import { isTerminalOfferStatus } from "@/lib/offers/transitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const patchOfferSchema = z.object({
  action: z.enum(["update", "withdraw"]).default("update"),
  offer_kind: z.enum(["employment", "internship"]).optional(),
  duration_months: z.coerce.number().int().min(1).max(24).optional().nullable(),
  end_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  monthly_stipend: z.coerce.number().finite().min(0).max(10_000_000).optional().nullable(),
  designation: z.string().trim().min(2).max(160).optional(),
  company_name: z.string().trim().min(1).max(160).optional(),
  department: z.string().trim().max(120).optional().nullable(),
  work_location: z.string().trim().max(160).optional().nullable(),
  employment_type: z.string().trim().max(60).optional(),
  currency: z.string().trim().min(3).max(6).optional(),
  ctc_annual: z.coerce.number().finite().min(0).max(500_000_000).optional(),
  fixed_pay: z.coerce.number().finite().min(0).max(500_000_000).optional().nullable(),
  variable_pay: z.coerce.number().finite().min(0).max(500_000_000).optional().nullable(),
  joining_bonus: z.coerce.number().finite().min(0).max(500_000_000).optional().nullable(),
  probation_months: z.coerce.number().int().min(0).max(24).optional(),
  notice_period_days: z.coerce.number().int().min(0).max(180).optional(),
  joining_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  expiry_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  signatory_name: z.string().trim().max(120).optional().nullable(),
  signatory_title: z.string().trim().max(120).optional().nullable(),
  rendered_subject: z.string().trim().max(240).optional(),
  rendered_body: z.string().trim().max(30_000).optional(),
  candidate_address: z.string().trim().max(500).optional().nullable(),
  ctc_breakup: z.record(z.coerce.number().finite().min(0)).optional().nullable(),
  esign_provider: z.enum(["built_in", "zoho_sign", "docusign"]).optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  reason: z.string().trim().max(500).optional(),
});

async function verifyOfferAccess(offerId: number, userId: number) {
  const res = await query(
    `SELECT o.id, o.status, o.created_by_user_id
     FROM offers o
     JOIN candidates c ON c.id = o.candidate_id
     WHERE o.id = $1
       AND (${candidateAccessPredicate("c", "$2")} OR o.created_by_user_id = $2::bigint
            OR EXISTS (SELECT 1 FROM offer_approval_steps s WHERE s.offer_id = o.id AND s.approver_user_id = $2::bigint))
     LIMIT 1`,
    [offerId, userId]
  );
  return res.rows[0] as { id: number; status: string; created_by_user_id: number | null } | undefined;
}

export async function GET(_request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("pipeline.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const offerId = parsePositiveInt(context.params.id);
  if (!offerId) return NextResponse.json({ error: "Invalid offer id" }, { status: 400, headers: NO_STORE });

  const access = await verifyOfferAccess(offerId, auth.access.user_id);
  if (!access) return NextResponse.json({ error: "Offer not found" }, { status: 404, headers: NO_STORE });

  const details = await getOfferWithDetails(offerId);
  return NextResponse.json(details, { headers: NO_STORE });
}

export async function PATCH(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const offerId = parsePositiveInt(context.params.id);
  if (!offerId) return NextResponse.json({ error: "Invalid offer id" }, { status: 400, headers: NO_STORE });

  const access = await verifyOfferAccess(offerId, auth.access.user_id);
  if (!access) return NextResponse.json({ error: "Offer not found" }, { status: 404, headers: NO_STORE });

  const parsed = patchOfferSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid update payload" }, { status: 400, headers: NO_STORE });
  }
  const body = parsed.data;

  if (body.action === "withdraw") {
    if (isTerminalOfferStatus(access.status)) {
      return NextResponse.json({ error: `Cannot withdraw an offer that is already ${access.status}.` }, { status: 409, headers: NO_STORE });
    }
    await query(
      `UPDATE offers SET status = 'withdrawn', withdrawn_at = NOW(), declined_reason = COALESCE($2, declined_reason), updated_at = NOW()
       WHERE id = $1`,
      [offerId, body.reason || null]
    );
    await recordOfferEvent({
      offerId,
      eventType: "withdrawn",
      actorUserId: auth.access.user_id,
      actorLabel: auth.access.email,
      message: body.reason ? `Offer withdrawn: ${body.reason}` : "Offer withdrawn.",
    });
    await writeAuditLog({ actorUserId: auth.access.user_id, action: "offer.withdrawn", metadata: { offer_id: offerId } });
    return NextResponse.json(await getOfferWithDetails(offerId), { headers: NO_STORE });
  }

  if (!["draft", "rejected"].includes(access.status)) {
    return NextResponse.json(
      { error: "Only draft or rejected offers can be edited. Withdraw and create a new version instead." },
      { status: 409, headers: NO_STORE }
    );
  }

  const updates: string[] = [];
  const params: unknown[] = [offerId];
  const push = (col: string, val: unknown) => {
    params.push(val);
    updates.push(`${col} = $${params.length}`);
  };

  if (body.offer_kind !== undefined) push("offer_kind", body.offer_kind);
  if (body.duration_months !== undefined) push("duration_months", body.duration_months);
  if (body.end_date !== undefined) push("end_date", body.end_date);
  if (body.monthly_stipend !== undefined) push("monthly_stipend", body.monthly_stipend);
  if (body.designation !== undefined) push("designation", body.designation);
  if (body.company_name !== undefined) push("company_name", body.company_name);
  if (body.department !== undefined) push("department", body.department);
  if (body.work_location !== undefined) push("work_location", body.work_location);
  if (body.employment_type !== undefined) push("employment_type", body.employment_type);
  if (body.currency !== undefined) push("currency", body.currency.toUpperCase());
  if (body.ctc_annual !== undefined) push("ctc_annual", body.ctc_annual);
  if (body.fixed_pay !== undefined) push("fixed_pay", body.fixed_pay);
  if (body.variable_pay !== undefined) push("variable_pay", body.variable_pay);
  if (body.joining_bonus !== undefined) push("joining_bonus", body.joining_bonus);
  if (body.probation_months !== undefined) push("probation_months", body.probation_months);
  if (body.notice_period_days !== undefined) push("notice_period_days", body.notice_period_days);
  if (body.joining_date !== undefined) push("joining_date", body.joining_date);
  if (body.expiry_date !== undefined) push("expiry_date", body.expiry_date);
  if (body.signatory_name !== undefined) push("signatory_name", body.signatory_name);
  if (body.signatory_title !== undefined) push("signatory_title", body.signatory_title);
  if (body.rendered_subject !== undefined) push("rendered_subject", body.rendered_subject);
  if (body.rendered_body !== undefined) push("rendered_body", body.rendered_body);
  if (body.candidate_address !== undefined) push("candidate_address", body.candidate_address);
  if (body.ctc_breakup !== undefined) {
    params.push(JSON.stringify(body.ctc_breakup || {}));
    updates.push(`ctc_breakup = $${params.length}::jsonb`);
  }
  if (body.esign_provider !== undefined) push("esign_provider", body.esign_provider);
  if (body.notes !== undefined) push("notes", body.notes);

  if (updates.length > 0) {
    updates.push("updated_at = NOW()");
    await query(`UPDATE offers SET ${updates.join(", ")} WHERE id = $1`, params);
    await recordOfferEvent({
      offerId,
      eventType: "updated",
      actorUserId: auth.access.user_id,
      actorLabel: auth.access.email,
      message: "Updated offer details.",
    });
  }

  return NextResponse.json(await getOfferWithDetails(offerId), { headers: NO_STORE });
}

export async function DELETE(_request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const offerId = parsePositiveInt(context.params.id);
  if (!offerId) return NextResponse.json({ error: "Invalid offer id" }, { status: 400, headers: NO_STORE });

  const access = await verifyOfferAccess(offerId, auth.access.user_id);
  if (!access) return NextResponse.json({ error: "Offer not found" }, { status: 404, headers: NO_STORE });
  if (access.status !== "draft") {
    return NextResponse.json(
      { error: "Only draft offers can be deleted. Withdraw sent/approved offers to preserve audit history." },
      { status: 409, headers: NO_STORE }
    );
  }

  await query(`DELETE FROM offers WHERE id = $1`, [offerId]);
  await writeAuditLog({ actorUserId: auth.access.user_id, action: "offer.deleted", metadata: { offer_id: offerId } });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
