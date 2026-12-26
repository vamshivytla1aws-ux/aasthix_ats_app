import { query } from "@/lib/db";
import { buildOfferMergeValues, formatOfferReference, renderOfferTemplate } from "@/lib/offers/templates";
import { generateOfferPdf } from "@/lib/offers/pdf";
import { getOfferBrandSettings } from "@/lib/offers/branding";
import type { OfferStatus } from "@/lib/offers/transitions";

export type OfferRow = {
  id: number;
  application_id: number;
  candidate_id: number;
  job_id: number;
  template_id: number | null;
  parent_offer_id: number | null;
  version: number;
  offer_kind?: "employment" | "internship";
  duration_months?: number | null;
  end_date?: string | null;
  monthly_stipend?: string | number | null;
  designation: string;
  company_name: string;
  department: string | null;
  work_location: string | null;
  employment_type: string;
  currency: string;
  ctc_annual: string | number;
  fixed_pay: string | number | null;
  variable_pay: string | number | null;
  joining_bonus: string | number | null;
  probation_months: number;
  notice_period_days: number;
  joining_date: string | null;
  expiry_date: string | null;
  signatory_name: string | null;
  signatory_title: string | null;
  custom_fields: Record<string, string | number | null>;
  candidate_address?: string | null;
  ctc_breakup?: Record<string, unknown> | null;
  notes: string | null;
  rendered_subject: string | null;
  rendered_body: string | null;
  status: OfferStatus;
  esign_provider: "built_in" | "zoho_sign" | "docusign";
  esign_envelope_id: string | null;
  esign_status: string | null;
  esign_signing_url: string | null;
  pdf_sha256: string | null;
  signed_pdf_sha256: string | null;
  signed_by_name: string | null;
  signed_ip: string | null;
  declined_reason: string | null;
  approved_at: string | null;
  sent_at: string | null;
  viewed_at: string | null;
  signed_at: string | null;
  withdrawn_at: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
  candidate_name?: string;
  candidate_email?: string;
  candidate_phone?: string;
  job_title?: string;
  template_name?: string | null;
  creator_name?: string | null;
};

export type OfferApprovalStepRow = {
  id: number;
  offer_id: number;
  step_order: number;
  step_label: string;
  approver_role: string | null;
  approver_user_id: number | null;
  approver_name?: string | null;
  approver_email?: string | null;
  status: "waiting" | "pending" | "approved" | "rejected" | "skipped";
  comment: string | null;
  decided_by_user_id: number | null;
  decided_by_name?: string | null;
  decided_at: string | null;
};

const OFFER_SELECT_COLUMNS = `
  o.id, o.application_id, o.candidate_id, o.job_id, o.template_id, o.parent_offer_id, o.version,
  o.offer_kind, o.duration_months, o.end_date, o.monthly_stipend,
  o.designation, o.company_name, o.department, o.work_location, o.employment_type, o.currency,
  o.ctc_annual, o.fixed_pay, o.variable_pay, o.joining_bonus, o.probation_months, o.notice_period_days,
  o.joining_date, o.expiry_date, o.signatory_name, o.signatory_title, o.custom_fields, o.notes,
  o.candidate_address, o.ctc_breakup,
  o.rendered_subject, o.rendered_body, o.status,
  o.esign_provider, o.esign_envelope_id, o.esign_status, o.esign_signing_url,
  o.pdf_sha256, o.signed_pdf_sha256, o.signed_by_name, o.signed_ip, o.declined_reason,
  o.approved_at, o.sent_at, o.viewed_at, o.signed_at, o.withdrawn_at,
  o.created_by_user_id, o.created_at, o.updated_at,
  c.full_name AS candidate_name, c.email AS candidate_email, c.phone AS candidate_phone,
  j.title AS job_title,
  t.name AS template_name,
  u.full_name AS creator_name
`;

export async function getOfferWithDetails(offerId: number) {
  const offerRes = await query(
    `SELECT ${OFFER_SELECT_COLUMNS}
     FROM offers o
     JOIN candidates c ON c.id = o.candidate_id
     JOIN jobs j ON j.id = o.job_id
     LEFT JOIN offer_templates t ON t.id = o.template_id
     LEFT JOIN users u ON u.id = o.created_by_user_id
     WHERE o.id = $1
     LIMIT 1`,
    [offerId]
  );
  if (offerRes.rowCount === 0) return null;
  const offer = offerRes.rows[0] as OfferRow;

  const [stepsRes, eventsRes] = await Promise.all([
    query(
      `SELECT s.id, s.offer_id, s.step_order, s.step_label, s.approver_role, s.approver_user_id,
              au.full_name AS approver_name, au.email AS approver_email,
              s.status, s.comment, s.decided_by_user_id, du.full_name AS decided_by_name, s.decided_at
       FROM offer_approval_steps s
       LEFT JOIN users au ON au.id = s.approver_user_id
       LEFT JOIN users du ON du.id = s.decided_by_user_id
       WHERE s.offer_id = $1
       ORDER BY s.step_order ASC`,
      [offerId]
    ),
    query(
      `SELECT e.id, e.offer_id, e.event_type, e.actor_user_id, e.actor_label, e.message, e.metadata, e.created_at
       FROM offer_events e
       WHERE e.offer_id = $1
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT 100`,
      [offerId]
    ),
  ]);

  return {
    offer: { ...offer, offer_ref: formatOfferReference(offer.id, offer.created_at) },
    approval_steps: stepsRes.rows as OfferApprovalStepRow[],
    events: eventsRes.rows,
  };
}

export function renderOfferSnapshot(
  offer: {
    id: number;
    created_at?: string | null;
    candidate_name?: string | null;
    candidate_email?: string | null;
    job_title?: string | null;
    company_name?: string | null;
    designation?: string | null;
    department?: string | null;
    work_location?: string | null;
    employment_type?: string | null;
    currency?: string | null;
    ctc_annual?: number | string | null;
    fixed_pay?: number | string | null;
    variable_pay?: number | string | null;
    joining_bonus?: number | string | null;
    joining_date?: string | null;
    expiry_date?: string | null;
    probation_months?: number | null;
    notice_period_days?: number | null;
    signatory_name?: string | null;
    signatory_title?: string | null;
    custom_fields?: Record<string, string | number | null>;
  },
  subjectTemplate: string,
  bodyTemplate: string
) {
  const values = buildOfferMergeValues({
    id: offer.id,
    issueDate: offer.created_at || new Date(),
    candidateName: offer.candidate_name,
    candidateEmail: offer.candidate_email,
    jobTitle: offer.job_title,
    companyName: offer.company_name,
    designation: offer.designation,
    department: offer.department,
    workLocation: offer.work_location,
    employmentType: offer.employment_type,
    currency: offer.currency,
    ctcAnnual: offer.ctc_annual,
    fixedPay: offer.fixed_pay,
    variablePay: offer.variable_pay,
    joiningBonus: offer.joining_bonus,
    joiningDate: offer.joining_date,
    expiryDate: offer.expiry_date,
    probationMonths: offer.probation_months,
    noticePeriodDays: offer.notice_period_days,
    signatoryName: offer.signatory_name,
    signatoryTitle: offer.signatory_title,
    customFields: offer.custom_fields,
  });

  return {
    subject: renderOfferTemplate(subjectTemplate, values),
    body: renderOfferTemplate(bodyTemplate, values),
  };
}

export async function generatePdfForOfferRow(offer: OfferRow) {
  const body =
    offer.rendered_body ||
    `Dear ${offer.candidate_name || "Candidate"},\n\nWe are pleased to offer you the role of ${offer.designation} at ${offer.company_name}.`;

  const signature =
    offer.status === "signed" && offer.signed_by_name && offer.signed_at
      ? {
          signedByName: offer.signed_by_name,
          signedAt: offer.signed_at,
          signedIp: offer.signed_ip,
          provider:
            offer.esign_provider === "zoho_sign"
              ? "Zoho Sign"
              : offer.esign_provider === "docusign"
                ? "DocuSign"
                : "Aasthix E-Sign",
          documentSha256: offer.pdf_sha256,
        }
      : null;

  const branding = await getOfferBrandSettings(true);

  return generateOfferPdf({
    offerId: offer.id,
    offerKind: offer.offer_kind === "internship" ? "internship" : "employment",
    durationMonths: offer.duration_months ?? null,
    endDate: offer.end_date ?? null,
    monthlyStipend: offer.monthly_stipend ?? null,
    companyName: offer.company_name || branding.company_name,
    candidateName: offer.candidate_name || "Candidate",
    candidateEmail: offer.candidate_email,
    candidateAddress: offer.candidate_address || offer.work_location,
    designation: offer.designation,
    department: offer.department,
    workLocation: offer.work_location,
    employmentType: offer.employment_type,
    currency: offer.currency,
    ctcAnnual: offer.ctc_annual,
    fixedPay: offer.fixed_pay,
    variablePay: offer.variable_pay,
    joiningBonus: offer.joining_bonus,
    probationMonths: offer.probation_months,
    noticePeriodDays: offer.notice_period_days,
    joiningDate: offer.joining_date,
    expiryDate: offer.expiry_date,
    issueDate: offer.sent_at || offer.created_at,
    renderedBody: body,
    signatoryName: offer.signatory_name || branding.default_signatory_name,
    signatoryTitle: offer.signatory_title || branding.default_signatory_title,
    ctcBreakup: offer.ctc_breakup,
    branding,
    signature,
  });
}

export async function recordOfferEvent(input: {
  offerId: number;
  eventType: string;
  actorUserId?: number | null;
  actorLabel?: string | null;
  message: string;
  metadata?: Record<string, unknown>;
}) {
  await query(
    `INSERT INTO offer_events (offer_id, event_type, actor_user_id, actor_label, message, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      input.offerId,
      input.eventType,
      input.actorUserId ?? null,
      input.actorLabel ?? null,
      input.message.slice(0, 1000),
      JSON.stringify(input.metadata || {}),
    ]
  );
}

export function canUserDecideApprovalStep(
  user: { user_id: number; role: string; permissions: Record<string, boolean> },
  step: { approver_user_id: number | null; approver_role: string | null },
  offerCreatorId: number | null
): { allowed: boolean; reason?: string } {
  const roleLower = String(user.role || "").toLowerCase();
  const isOwner = roleLower === "workspace_owner" || roleLower === "owner";
  const isAdmin = isOwner || roleLower === "admin";
  const isCreator = offerCreatorId != null && Number(offerCreatorId) === Number(user.user_id);

  // Prevent self-approval unless caller is workspace_owner
  if (isCreator && !isOwner) {
    return { allowed: false, reason: "You cannot approve your own offer. Assign another approver." };
  }

  if (isAdmin) return { allowed: true };
  if (step.approver_user_id != null && Number(step.approver_user_id) === Number(user.user_id)) {
    return { allowed: true };
  }
  if (step.approver_role && String(step.approver_role).toLowerCase() === roleLower) {
    return { allowed: true };
  }
  if (user.permissions["approvals.manage"] === true && step.approver_user_id == null) {
    return { allowed: true };
  }
  return { allowed: false, reason: "You are not the assigned approver for this step." };
}

export { OFFER_SELECT_COLUMNS };
