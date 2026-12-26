import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { writeAuditLog } from "@/lib/auditLog";
import { hashOfferSigningToken } from "@/lib/offers/esign";
import { formatOfferReference } from "@/lib/offers/templates";
import { generatePdfForOfferRow, recordOfferEvent, type OfferRow } from "@/lib/offers/service";
import { OFFER_SELECT_COLUMNS } from "@/lib/offers/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const publicActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("sign"),
    signed_name: z.string().trim().min(2).max(120),
    accept_terms: z.literal(true),
  }),
  z.object({
    action: z.literal("decline"),
    reason: z.string().trim().max(500).optional(),
  }),
]);

async function loadOfferByToken(rawToken: string): Promise<OfferRow | null> {
  const token = String(rawToken || "").trim();
  if (token.length < 24) return null;
  const tokenHash = hashOfferSigningToken(token);
  const res = await query(
    `SELECT ${OFFER_SELECT_COLUMNS}
     FROM offers o
     JOIN candidates c ON c.id = o.candidate_id
     JOIN jobs j ON j.id = o.job_id
     LEFT JOIN offer_templates t ON t.id = o.template_id
     LEFT JOIN users u ON u.id = o.created_by_user_id
     WHERE o.public_token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );
  return (res.rows[0] as OfferRow) || null;
}

function isExpired(expiryDate: string | null): boolean {
  if (!expiryDate) return false;
  const endOfDay = new Date(`${String(expiryDate).slice(0, 10)}T23:59:59+05:30`);
  return Number.isFinite(endOfDay.getTime()) && endOfDay.getTime() < Date.now();
}

export async function GET(request: Request, context: { params: { token: string } }) {
  const ip = getClientIp(request);
  const rate = checkSlidingRateLimit(`offer:pub:get:${ip}`, 60, 60_000);
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: NO_STORE });
  }

  const offer = await loadOfferByToken(context.params.token);
  if (!offer) {
    return NextResponse.json({ error: "Offer link is invalid or has been revoked." }, { status: 404, headers: NO_STORE });
  }

  if (["sent", "viewed"].includes(offer.status) && isExpired(offer.expiry_date)) {
    await query(`UPDATE offers SET status = 'expired', updated_at = NOW() WHERE id = $1 AND status IN ('sent', 'viewed')`, [offer.id]);
    offer.status = "expired";
  } else if (offer.status === "sent") {
    await query(`UPDATE offers SET status = 'viewed', viewed_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'sent'`, [offer.id]);
    offer.status = "viewed";
    offer.viewed_at = new Date().toISOString();
    await recordOfferEvent({
      offerId: offer.id,
      eventType: "viewed",
      actorLabel: offer.candidate_name || "Candidate",
      message: "Candidate opened the offer letter.",
      metadata: { ip },
    });
  }

  return NextResponse.json(
    {
      offer_ref: formatOfferReference(offer.id, offer.created_at),
      offer_kind: offer.offer_kind === "internship" ? "internship" : "employment",
      duration_months: offer.duration_months ?? null,
      end_date: offer.end_date ?? null,
      monthly_stipend: offer.monthly_stipend ?? null,
      status: offer.status,
      company_name: offer.company_name,
      candidate_name: offer.candidate_name,
      designation: offer.designation,
      department: offer.department,
      work_location: offer.work_location,
      employment_type: offer.employment_type,
      currency: offer.currency,
      ctc_annual: offer.ctc_annual,
      fixed_pay: offer.fixed_pay,
      variable_pay: offer.variable_pay,
      joining_bonus: offer.joining_bonus,
      joining_date: offer.joining_date,
      expiry_date: offer.expiry_date,
      rendered_subject: offer.rendered_subject,
      rendered_body: offer.rendered_body,
      signatory_name: offer.signatory_name,
      signatory_title: offer.signatory_title,
      signed_by_name: offer.signed_by_name,
      signed_at: offer.signed_at,
      declined_reason: offer.declined_reason,
      pdf_sha256: offer.pdf_sha256,
    },
    { headers: NO_STORE }
  );
}

export async function POST(request: Request, context: { params: { token: string } }) {
  const ip = getClientIp(request);
  const rate = checkSlidingRateLimit(`offer:pub:post:${ip}`, 20, 60_000);
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: NO_STORE });
  }

  const offer = await loadOfferByToken(context.params.token);
  if (!offer) {
    return NextResponse.json({ error: "Offer link is invalid or has been revoked." }, { status: 404, headers: NO_STORE });
  }

  if (["sent", "viewed"].includes(offer.status) && isExpired(offer.expiry_date)) {
    await query(`UPDATE offers SET status = 'expired', updated_at = NOW() WHERE id = $1`, [offer.id]);
    return NextResponse.json({ error: "This offer has expired." }, { status: 409, headers: NO_STORE });
  }
  if (!["sent", "viewed"].includes(offer.status)) {
    return NextResponse.json(
      { error: `This offer can no longer be updated (status: ${offer.status}).` },
      { status: 409, headers: NO_STORE }
    );
  }

  const parsed = publicActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Please provide your full name and accept the offer terms." }, { status: 400, headers: NO_STORE });
  }

  const userAgent = (request.headers.get("user-agent") || "").slice(0, 300);

  if (parsed.data.action === "decline") {
    const upd = await query(
      `UPDATE offers
       SET status = 'declined', declined_reason = $2, updated_at = NOW()
       WHERE id = $1 AND status IN ('sent', 'viewed')
       RETURNING id`,
      [offer.id, parsed.data.reason || null]
    );
    if (upd.rowCount === 0) {
      return NextResponse.json({ error: "Offer status already changed." }, { status: 409, headers: NO_STORE });
    }
    await recordOfferEvent({
      offerId: offer.id,
      eventType: "declined",
      actorLabel: offer.candidate_name || "Candidate",
      message: parsed.data.reason ? `Candidate declined offer: ${parsed.data.reason}` : "Candidate declined offer.",
      metadata: { ip },
    });
    if (offer.created_by_user_id) {
      await query(
        `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
         VALUES ($1, $2, 'offer_declined', $3, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
         ON CONFLICT (user_id, application_id, type)
         DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
        [offer.created_by_user_id, offer.application_id, `${offer.candidate_name || "Candidate"} declined the offer for ${offer.designation}.`]
      ).catch(() => {});
    }
    return NextResponse.json({ ok: true, status: "declined" }, { headers: NO_STORE });
  }

  const signedAtIso = new Date().toISOString();
  // Atomically claim the transition BEFORE rendering the signed PDF to avoid wasted CPU on duplicate POSTs
  const upd = await query(
    `UPDATE offers
     SET status = 'signed',
         esign_status = 'signed',
         signed_by_name = $2,
         signed_at = $3,
         signed_ip = $4,
         signed_user_agent = $5,
         updated_at = NOW()
     WHERE id = $1 AND status IN ('sent', 'viewed')
     RETURNING id`,
    [offer.id, parsed.data.signed_name, signedAtIso, ip, userAgent]
  );
  if (upd.rowCount === 0) {
    return NextResponse.json({ error: "Offer status already changed." }, { status: 409, headers: NO_STORE });
  }

  const signedPdf = await generatePdfForOfferRow({
    ...offer,
    status: "signed",
    signed_by_name: parsed.data.signed_name,
    signed_at: signedAtIso,
    signed_ip: ip,
  });
  await query(`UPDATE offers SET signed_pdf_sha256 = $2 WHERE id = $1`, [offer.id, signedPdf.sha256]);

  await recordOfferEvent({
    offerId: offer.id,
    eventType: "signed",
    actorLabel: parsed.data.signed_name,
    message: `Electronically signed by ${parsed.data.signed_name}.`,
    metadata: { ip, signed_pdf_sha256: signedPdf.sha256 },
  });

  if (offer.created_by_user_id) {
    await query(
      `INSERT INTO alerts (user_id, application_id, type, message, status, read_at, expires_at, created_at)
       VALUES ($1, $2, 'offer_signed', $3, 'unread', NULL, NOW() + INTERVAL '7 days', NOW())
       ON CONFLICT (user_id, application_id, type)
       DO UPDATE SET message = EXCLUDED.message, status = 'unread', read_at = NULL, expires_at = NOW() + INTERVAL '7 days', created_at = NOW()`,
      [offer.created_by_user_id, offer.application_id, `${parsed.data.signed_name} signed the offer for ${offer.designation}!`]
    ).catch(() => {});
  }

  await writeAuditLog({
    actorUserId: offer.created_by_user_id,
    action: "offer.signed",
    metadata: { offer_id: offer.id, provider: "built_in", signed_pdf_sha256: signedPdf.sha256 },
  });

  return NextResponse.json(
    {
      ok: true,
      status: "signed",
      signed_by_name: parsed.data.signed_name,
      signed_at: signedAtIso,
      signed_pdf_sha256: signedPdf.sha256,
    },
    { headers: NO_STORE }
  );
}
