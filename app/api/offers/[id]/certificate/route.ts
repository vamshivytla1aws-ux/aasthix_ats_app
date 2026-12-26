import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { buildInternshipCertificateFilename } from "@/lib/offers/templates";
import { getOfferBrandSettings } from "@/lib/offers/branding";
import { generateInternshipCertificatePdf } from "@/lib/offers/pdf";
import { OFFER_SELECT_COLUMNS, type OfferRow } from "@/lib/offers/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("pipeline.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const offerId = parsePositiveInt(context.params.id);
  if (!offerId) return NextResponse.json({ error: "Invalid offer id" }, { status: 400 });

  const res = await query(
    `SELECT ${OFFER_SELECT_COLUMNS}
     FROM offers o
     JOIN candidates c ON c.id = o.candidate_id
     JOIN jobs j ON j.id = o.job_id
     LEFT JOIN offer_templates t ON t.id = o.template_id
     LEFT JOIN users u ON u.id = o.created_by_user_id
     WHERE o.id = $1
       AND (${candidateAccessPredicate("c", "$2")} OR o.created_by_user_id = $2::bigint
            OR EXISTS (SELECT 1 FROM offer_approval_steps s WHERE s.offer_id = o.id AND s.approver_user_id = $2::bigint))
     LIMIT 1`,
    [offerId, auth.access.user_id]
  );
  if (res.rowCount === 0) return NextResponse.json({ error: "Offer not found" }, { status: 404 });

  const offer = res.rows[0] as OfferRow;
  if (offer.offer_kind !== "internship") {
    return NextResponse.json(
      { error: "Completion certificates are only available for internship offers." },
      { status: 400 }
    );
  }
  if (offer.status !== "signed") {
    return NextResponse.json(
      { error: "Completion certificates can only be downloaded for signed internships." },
      { status: 409 }
    );
  }

  const branding = await getOfferBrandSettings(true);
  const { buffer, sha256 } = await generateInternshipCertificatePdf({
    offerId: offer.id,
    companyName: offer.company_name || branding.company_name,
    candidateName: offer.candidate_name || "Intern",
    designation: offer.designation,
    department: offer.department,
    durationMonths: offer.duration_months ?? 6,
    startDate: offer.joining_date,
    endDate: offer.end_date,
    issueDate: new Date(),
    signatoryName: offer.signatory_name || branding.default_signatory_name,
    signatoryTitle: offer.signatory_title || branding.default_signatory_title,
    branding,
  });

  const filename = buildInternshipCertificateFilename(offer.candidate_name);

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Certificate-PDF-SHA256": sha256,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
