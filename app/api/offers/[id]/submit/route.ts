import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { generatePdfForOfferRow, getOfferWithDetails, OFFER_SELECT_COLUMNS, recordOfferEvent, type OfferRow } from "@/lib/offers/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(_request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const offerId = parsePositiveInt(context.params.id);
  if (!offerId) return NextResponse.json({ error: "Invalid offer id" }, { status: 400, headers: NO_STORE });

  const offerRes = await query(
    `SELECT ${OFFER_SELECT_COLUMNS}
     FROM offers o
     JOIN candidates c ON c.id = o.candidate_id
     JOIN jobs j ON j.id = o.job_id
     LEFT JOIN offer_templates t ON t.id = o.template_id
     LEFT JOIN users u ON u.id = o.created_by_user_id
     WHERE o.id = $1 AND (${candidateAccessPredicate("c", "$2")} OR o.created_by_user_id = $2::bigint)
     LIMIT 1`,
    [offerId, auth.access.user_id]
  );
  if (offerRes.rowCount === 0) {
    return NextResponse.json({ error: "Offer not found" }, { status: 404, headers: NO_STORE });
  }
  const offer = offerRes.rows[0] as OfferRow;

  if (!["draft", "rejected"].includes(offer.status)) {
    return NextResponse.json(
      { error: `Offer in status '${offer.status}' cannot be submitted for approval.` },
      { status: 409, headers: NO_STORE }
    );
  }

  // Snapshot PDF hash before sending into approval chain
  const pdfResult = await generatePdfForOfferRow(offer);

  const stepsRes = await query(
    `SELECT id, step_order, step_label, approver_user_id, approver_role
     FROM offer_approval_steps
     WHERE offer_id = $1
     ORDER BY step_order ASC`,
    [offerId]
  );

  if (stepsRes.rowCount === 0) {
    return NextResponse.json(
      { error: "Add at least one approval step before submitting." },
      { status: 400, headers: NO_STORE }
    );
  }

  // Reset all steps cleanly & activate step 1
  await query(
    `UPDATE offer_approval_steps
     SET status = CASE WHEN step_order = 1 THEN 'pending' ELSE 'waiting' END,
         comment = NULL,
         decided_by_user_id = NULL,
         decided_at = NULL
     WHERE offer_id = $1`,
    [offerId]
  );

  await query(
    `UPDATE offers
     SET status = 'pending_approval',
         pdf_sha256 = $2,
         updated_at = NOW()
     WHERE id = $1`,
    [offerId, pdfResult.sha256]
  );

  const firstStep = stepsRes.rows[0] as { step_label: string; approver_user_id: number | null };
  if (firstStep.approver_user_id) {
    await query(
      `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
       VALUES ($1, $2, 'offer_approval_needed', $3, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
       ON CONFLICT (user_id, application_id, type)
       DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
      [
        firstStep.approver_user_id,
        offer.application_id,
        `Offer approval needed (${firstStep.step_label}) for ${offer.candidate_name || "Candidate"} — ${offer.designation}.`,
      ]
    ).catch(() => {});
  }

  await recordOfferEvent({
    offerId,
    eventType: "submitted_for_approval",
    actorUserId: auth.access.user_id,
    actorLabel: auth.access.email,
    message: `Submitted for approval (Step 1: ${firstStep.step_label}).`,
    metadata: { pdf_sha256: pdfResult.sha256 },
  });

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "offer.submitted",
    metadata: { offer_id: offerId, pdf_sha256: pdfResult.sha256 },
  });

  return NextResponse.json(await getOfferWithDetails(offerId), { headers: NO_STORE });
}
