import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { canUserDecideApprovalStep, getOfferWithDetails, recordOfferEvent } from "@/lib/offers/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const decisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  comment: z.string().trim().max(1000).optional(),
});

export async function POST(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("pipeline.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const user = auth.access;

  const offerId = parsePositiveInt(context.params.id);
  if (!offerId) return NextResponse.json({ error: "Invalid offer id" }, { status: 400, headers: NO_STORE });

  const parsed = decisionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "decision must be 'approve' or 'reject'." }, { status: 400, headers: NO_STORE });
  }
  const { decision, comment } = parsed.data;

  const offerRes = await query(
    `SELECT o.id, o.status, o.application_id, o.designation, o.created_by_user_id, c.full_name AS candidate_name
     FROM offers o
     JOIN candidates c ON c.id = o.candidate_id
     WHERE o.id = $1 LIMIT 1`,
    [offerId]
  );
  if (offerRes.rowCount === 0) {
    return NextResponse.json({ error: "Offer not found" }, { status: 404, headers: NO_STORE });
  }
  const offer = offerRes.rows[0] as {
    id: number;
    status: string;
    application_id: number;
    designation: string;
    created_by_user_id: number | null;
    candidate_name: string | null;
  };
  if (offer.status !== "pending_approval") {
    return NextResponse.json({ error: "This offer is not awaiting approval." }, { status: 409, headers: NO_STORE });
  }

  const pendingStepRes = await query(
    `SELECT id, step_order, step_label, approver_user_id, approver_role
     FROM offer_approval_steps
     WHERE offer_id = $1 AND status = 'pending'
     ORDER BY step_order ASC
     LIMIT 1`,
    [offerId]
  );
  if (pendingStepRes.rowCount === 0) {
    return NextResponse.json({ error: "No pending approval step found." }, { status: 409, headers: NO_STORE });
  }
  const step = pendingStepRes.rows[0] as {
    id: number;
    step_order: number;
    step_label: string;
    approver_user_id: number | null;
    approver_role: string | null;
  };

  const canDecide = canUserDecideApprovalStep(user, step, offer.created_by_user_id);
  if (!canDecide.allowed) {
    return NextResponse.json({ error: canDecide.reason || "Forbidden" }, { status: 403, headers: NO_STORE });
  }

  const stepUpd = await query(
    `UPDATE offer_approval_steps
     SET status = $2, comment = $3, decided_by_user_id = $4, decided_at = NOW()
     WHERE id = $1 AND status = 'pending'
     RETURNING id`,
    [step.id, decision === "approve" ? "approved" : "rejected", comment || null, user.user_id]
  );
  if (stepUpd.rowCount === 0) {
    return NextResponse.json({ error: "This approval step was already decided." }, { status: 409, headers: NO_STORE });
  }

  if (decision === "reject") {
    await query(`UPDATE offers SET status = 'rejected', updated_at = NOW() WHERE id = $1`, [offerId]);
    if (offer.created_by_user_id) {
      await query(
        `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
         VALUES ($1, $2, 'offer_rejected', $3, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
         ON CONFLICT (user_id, application_id, type)
         DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
        [
          offer.created_by_user_id,
          offer.application_id,
          `Offer for ${offer.candidate_name || "Candidate"} (${offer.designation}) was rejected at "${step.step_label}".`,
        ]
      ).catch(() => {});
    }
    await recordOfferEvent({
      offerId,
      eventType: "step_rejected",
      actorUserId: user.user_id,
      actorLabel: user.email,
      message: `Rejected at step "${step.step_label}"${comment ? `: ${comment}` : "."}`,
      metadata: { step_order: step.step_order },
    });
    await writeAuditLog({ actorUserId: user.user_id, action: "offer.rejected", metadata: { offer_id: offerId, step: step.step_order } });
    return NextResponse.json(await getOfferWithDetails(offerId), { headers: NO_STORE });
  }

  // Approved: advance next waiting step OR finalize offer approval
  const nextStepRes = await query(
    `SELECT id, step_order, step_label, approver_user_id
     FROM offer_approval_steps
     WHERE offer_id = $1 AND status = 'waiting' AND step_order > $2
     ORDER BY step_order ASC
     LIMIT 1`,
    [offerId, step.step_order]
  );

  if (nextStepRes.rowCount && nextStepRes.rowCount > 0) {
    const nextStep = nextStepRes.rows[0] as { id: number; step_order: number; step_label: string; approver_user_id: number | null };
    await query(`UPDATE offer_approval_steps SET status = 'pending' WHERE id = $1`, [nextStep.id]);
    if (nextStep.approver_user_id) {
      await query(
        `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
         VALUES ($1, $2, 'offer_approval_needed', $3, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
         ON CONFLICT (user_id, application_id, type)
         DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
        [
          nextStep.approver_user_id,
          offer.application_id,
          `Offer approval needed (${nextStep.step_label}) for ${offer.candidate_name || "Candidate"} — ${offer.designation}.`,
        ]
      ).catch(() => {});
    }
    await recordOfferEvent({
      offerId,
      eventType: "step_approved",
      actorUserId: user.user_id,
      actorLabel: user.email,
      message: `Approved step "${step.step_label}". Advanced to "${nextStep.step_label}".`,
      metadata: { step_order: step.step_order, next_step_order: nextStep.step_order },
    });
  } else {
    await query(`UPDATE offers SET status = 'approved', approved_at = NOW(), updated_at = NOW() WHERE id = $1`, [offerId]);
    if (offer.created_by_user_id) {
      await query(
        `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
         VALUES ($1, $2, 'offer_approved', $3, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
         ON CONFLICT (user_id, application_id, type)
         DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
        [
          offer.created_by_user_id,
          offer.application_id,
          `Offer for ${offer.candidate_name || "Candidate"} (${offer.designation}) is fully approved and ready to send.`,
        ]
      ).catch(() => {});
    }
    await recordOfferEvent({
      offerId,
      eventType: "approved",
      actorUserId: user.user_id,
      actorLabel: user.email,
      message: `Final step "${step.step_label}" approved. Offer ready to send.`,
      metadata: { step_order: step.step_order },
    });
    await writeAuditLog({ actorUserId: user.user_id, action: "offer.approved", metadata: { offer_id: offerId } });
  }

  return NextResponse.json(await getOfferWithDetails(offerId), { headers: NO_STORE });
}
