import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { buildPublicUrl } from "@/lib/publicUrl";
import { sendEmailMessage } from "@/lib/sendEmail";
import { writeAuditLog } from "@/lib/auditLog";
import { buildOfferPdfFilename, formatOfferReference } from "@/lib/offers/templates";
import { createOfferSigningToken, dispatchOfferToEsign } from "@/lib/offers/esign";
import {
  generatePdfForOfferRow,
  getOfferWithDetails,
  OFFER_SELECT_COLUMNS,
  recordOfferEvent,
  type OfferRow,
} from "@/lib/offers/service";
import { isWhatsAppEnabled } from "@/lib/whatsapp/config";
import { sendCandidateWhatsAppTemplate } from "@/lib/whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const sendOfferSchema = z.object({
  provider: z.enum(["built_in", "zoho_sign", "docusign"]).optional(),
  send_email: z.boolean().default(true),
  send_whatsapp: z.boolean().default(false),
});

export async function POST(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const offerId = parsePositiveInt(context.params.id);
  if (!offerId) return NextResponse.json({ error: "Invalid offer id" }, { status: 400, headers: NO_STORE });

  const parsed = sendOfferSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid send payload" }, { status: 400, headers: NO_STORE });
  }
  const { send_email, send_whatsapp } = parsed.data;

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

  if (offer.status !== "approved") {
    return NextResponse.json(
      { error: `Offer must be fully approved before sending (current status: ${offer.status}).` },
      { status: 409, headers: NO_STORE }
    );
  }
  if (!offer.candidate_email) {
    return NextResponse.json({ error: "Candidate has no email address on file." }, { status: 400, headers: NO_STORE });
  }

  const provider = parsed.data.provider || offer.esign_provider || "built_in";
  const offerKind = offer.offer_kind === "internship" ? "internship" : "employment";
  const isInternship = offerKind === "internship";
  const offerRef = formatOfferReference(offer.id, offer.created_at);
  const subject =
    offer.rendered_subject ||
    (isInternship
      ? `Internship Offer Letter - ${offer.designation} (${offerRef})`
      : `Offer of Employment: ${offer.designation} at ${offer.company_name} (${offerRef})`);
  const filename = buildOfferPdfFilename(offer.candidate_name, false, offerKind);

  const { buffer: pdfBuffer, sha256: pdfSha256 } = await generatePdfForOfferRow(offer);
  const builtIn = provider === "built_in" ? createOfferSigningToken() : null;
  const publicSigningUrl = builtIn ? buildPublicUrl(`/offer/${builtIn.token}`) : null;

  const esignResult = await dispatchOfferToEsign(provider, {
    offerId: offer.id,
    offerRef,
    subject,
    candidateName: offer.candidate_name || "Candidate",
    candidateEmail: offer.candidate_email,
    pdfBuffer,
    filename,
    signingUrl: publicSigningUrl || undefined,
  });

  if (esignResult.status === "error") {
    await recordOfferEvent({
      offerId,
      eventType: "esign_error",
      actorUserId: auth.access.user_id,
      actorLabel: auth.access.email,
      message: `${provider} dispatch failed: ${esignResult.error || "Unknown error"}`,
    });
    return NextResponse.json(
      { error: esignResult.error || "Failed to dispatch offer to e-signature provider." },
      { status: 502, headers: NO_STORE }
    );
  }

  const updRes = await query(
    `UPDATE offers
     SET status = 'sent',
         esign_provider = $2,
         esign_envelope_id = $3,
         esign_status = 'sent',
         esign_signing_url = $4,
         public_token_hash = $5,
         pdf_sha256 = $6,
         sent_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND status = 'approved'
     RETURNING id`,
    [
      offerId,
      provider,
      esignResult.envelopeId,
      esignResult.signingUrl,
      builtIn?.tokenHash ?? null,
      pdfSha256,
    ]
  );
  if (updRes.rowCount === 0) {
    return NextResponse.json(
      { error: "Offer was already sent or its status changed." },
      { status: 409, headers: NO_STORE }
    );
  }

  // Send offer email with PDF attachment (non-blocking for provider-dispatched envelopes)
  let emailSent = false;
  if (send_email) {
    const letterNoun = isInternship ? "internship offer letter" : "offer letter";
    const emailBody = publicSigningUrl
      ? `Dear ${offer.candidate_name || "Candidate"},\n\nCongratulations! We are excited to share your ${letterNoun} (${offerRef}) for the role of ${offer.designation} at ${offer.company_name}.\n\nPlease review the attached PDF and sign electronically using your secure link:\n${publicSigningUrl}\n\nWarm regards,\n${offer.signatory_name || offer.company_name}`
      : `Dear ${offer.candidate_name || "Candidate"},\n\nCongratulations! We are excited to share your ${letterNoun} (${offerRef}) for the role of ${offer.designation} at ${offer.company_name}.\n\nYou will receive a separate e-signature request from ${provider === "zoho_sign" ? "Zoho Sign" : "DocuSign"} shortly. A copy of your ${letterNoun} PDF is also attached.\n\nWarm regards,\n${offer.signatory_name || offer.company_name}`;

    const mailResult = await sendEmailMessage({
      to: [offer.candidate_email],
      subject,
      text: emailBody,
      attachments: [{ filename, content: pdfBuffer, contentType: "application/pdf" }],
    }).catch(() => ({ sent: false as const }));
    emailSent = mailResult.sent;
  }

  // Optional opt-in WhatsApp notification (only when explicitly requested)
  let whatsappSent = false;
  if (send_whatsapp && isWhatsAppEnabled()) {
    const waRes = await sendCandidateWhatsAppTemplate({
      candidateId: offer.candidate_id,
      applicationId: offer.application_id,
      templateKey: "offer_sent",
      bodyParams: [offer.candidate_name || "Candidate", offer.designation, `${offerRef}`],
      actorUserId: auth.access.user_id,
    }).catch(() => null);
    whatsappSent = Boolean(waRes && "ok" in waRes && waRes.ok);
  }

  await recordOfferEvent({
    offerId,
    eventType: "sent",
    actorUserId: auth.access.user_id,
    actorLabel: auth.access.email,
    message: `Offer sent via ${provider}${emailSent ? " + email" : ""}${whatsappSent ? " + WhatsApp" : ""}.`,
    metadata: { provider, envelope_id: esignResult.envelopeId, pdf_sha256: pdfSha256, email_sent: emailSent, whatsapp_sent: whatsappSent },
  });

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "offer.sent",
    metadata: { offer_id: offerId, provider, envelope_id: esignResult.envelopeId, email_sent: emailSent },
  });

  const details = await getOfferWithDetails(offerId);
  return NextResponse.json(
    {
      ...details,
      signing_url: publicSigningUrl || esignResult.signingUrl,
      email_sent: emailSent,
      whatsapp_sent: whatsappSent,
    },
    { headers: NO_STORE }
  );
}
