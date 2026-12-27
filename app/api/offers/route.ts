import { NextResponse } from "next/server";
import { z } from "zod";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { computeEndDateIso, formatOfferReference } from "@/lib/offers/templates";
import { getOfferWithDetails, OFFER_SELECT_COLUMNS, renderOfferSnapshot } from "@/lib/offers/service";
import { buildDefaultBreakupForCtc } from "@/lib/offers/ctcBreakup";
import { getOfferBrandSettings } from "@/lib/offers/branding";
import { getDefaultEsignProvider } from "@/lib/offers/esign";
import { predictOfferOutcome } from "@/lib/offers/riskPredictor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const approvalStepSchema = z.object({
  step_label: z.string().trim().min(2).max(80),
  approver_role: z.string().trim().max(40).optional().nullable(),
  approver_user_id: z.coerce.number().int().positive().optional().nullable(),
});

const createOfferSchema = z.object({
  application_id: z.coerce.number().int().positive(),
  template_id: z.coerce.number().int().positive().optional().nullable(),
  offer_kind: z.enum(["employment", "internship"]).default("employment"),
  duration_months: z.coerce.number().int().min(1).max(24).optional().nullable(),
  end_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  monthly_stipend: z.coerce.number().finite().min(0).max(10_000_000).optional().nullable(),
  designation: z.string().trim().min(2).max(160).optional(),
  company_name: z.string().trim().min(1).max(160).optional(),
  department: z.string().trim().max(120).optional().nullable(),
  work_location: z.string().trim().max(160).optional().nullable(),
  employment_type: z.string().trim().max(60).optional(),
  currency: z.string().trim().min(3).max(6).default("INR"),
  ctc_annual: z.coerce.number().finite().min(0).max(500_000_000).default(0),
  fixed_pay: z.coerce.number().finite().min(0).max(500_000_000).optional().nullable(),
  variable_pay: z.coerce.number().finite().min(0).max(500_000_000).optional().nullable(),
  joining_bonus: z.coerce.number().finite().min(0).max(500_000_000).optional().nullable(),
  probation_months: z.coerce.number().int().min(0).max(24).default(6),
  notice_period_days: z.coerce.number().int().min(0).max(180).default(30),
  joining_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  expiry_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  signatory_name: z.string().trim().max(120).optional().nullable(),
  signatory_title: z.string().trim().max(120).optional().nullable(),
  esign_provider: z.enum(["built_in", "zoho_sign", "docusign"]).optional(),
  custom_subject: z.string().trim().max(240).optional().nullable(),
  custom_body: z.string().trim().max(30_000).optional().nullable(),
  candidate_address: z.string().trim().max(500).optional().nullable(),
  ctc_breakup: z.record(z.coerce.number().finite().min(0)).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  approval_steps: z.array(approvalStepSchema).max(6).optional(),
});

export async function GET(request: Request) {
  const auth = await requirePermission("pipeline.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const user = auth.access;

  try {
    const url = new URL(request.url);
    const candidateIdRaw = url.searchParams.get("candidate_id");
    const applicationIdRaw = url.searchParams.get("application_id");
    const statusRaw = (url.searchParams.get("status") || "").trim().toLowerCase();
    const pendingMine = ["1", "true", "yes"].includes((url.searchParams.get("pending_mine") || "").toLowerCase());

    const params: unknown[] = [user.user_id];
    const where: string[] = [
      `(${candidateAccessPredicate("c", "$1")} OR o.created_by_user_id = $1::bigint OR EXISTS (SELECT 1 FROM offer_approval_steps s WHERE s.offer_id = o.id AND s.approver_user_id = $1::bigint))`,
    ];

    if (candidateIdRaw) {
      const cid = parsePositiveInt(candidateIdRaw);
      if (!cid) return NextResponse.json({ error: "Invalid candidate_id" }, { status: 400, headers: NO_STORE });
      params.push(cid);
      where.push(`o.candidate_id = $${params.length}`);
    }
    if (applicationIdRaw) {
      const aid = parsePositiveInt(applicationIdRaw);
      if (!aid) return NextResponse.json({ error: "Invalid application_id" }, { status: 400, headers: NO_STORE });
      params.push(aid);
      where.push(`o.application_id = $${params.length}`);
    }
    if (statusRaw) {
      params.push(statusRaw);
      where.push(`o.status = $${params.length}`);
    }
    if (pendingMine) {
      const roleLower = String(user.role || "").toLowerCase();
      const isAdmin = ["workspace_owner", "owner", "admin"].includes(roleLower);
      params.push(roleLower, isAdmin);
      where.push(
        `o.status = 'pending_approval' AND EXISTS (
          SELECT 1 FROM offer_approval_steps s
          WHERE s.offer_id = o.id AND s.status = 'pending'
            AND (s.approver_user_id = $1::bigint OR lower(COALESCE(s.approver_role, '')) = $${params.length - 1} OR $${params.length}::boolean)
        )`
      );
    }

    const res = await query(
      `SELECT ${OFFER_SELECT_COLUMNS},
              c.expected_salary AS candidate_expected_salary,
              c.notice_period AS candidate_notice_period,
              (SELECT json_agg(json_build_object(
                'id', s.id,
                'step_order', s.step_order,
                'step_label', s.step_label,
                'approver_role', s.approver_role,
                'approver_user_id', s.approver_user_id,
                'status', s.status,
                'decided_at', s.decided_at
              ) ORDER BY s.step_order ASC)
               FROM offer_approval_steps s WHERE s.offer_id = o.id) AS approval_steps
       FROM offers o
       JOIN candidates c ON c.id = o.candidate_id
       JOIN jobs j ON j.id = o.job_id
       LEFT JOIN offer_templates t ON t.id = o.template_id
       LEFT JOIN users u ON u.id = o.created_by_user_id
       WHERE ${where.join(" AND ")}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT 100`,
      params
    );

    const waByCandidate = new Map<number, { last_in: string | null; last_out: string | null }>();
    const candidateIds = [...new Set((res.rows as Array<Record<string, unknown>>).map((r) => Number(r.candidate_id)).filter((n) => Number.isFinite(n) && n > 0))];
    if (candidateIds.length > 0) {
      try {
        const waRes = await query(
          `SELECT candidate_id,
                  MAX(created_at) FILTER (WHERE direction = 'inbound') AS last_in,
                  MAX(created_at) FILTER (WHERE direction = 'outbound') AS last_out
           FROM whatsapp_messages
           WHERE candidate_id = ANY($1::bigint[])
           GROUP BY candidate_id`,
          [candidateIds]
        );
        for (const w of waRes.rows as Array<{ candidate_id: number; last_in: string | null; last_out: string | null }>) {
          waByCandidate.set(Number(w.candidate_id), { last_in: w.last_in, last_out: w.last_out });
        }
      } catch {
        // whatsapp_messages table optional in legacy/mock setups
      }
    }

    const offers = (res.rows as Array<Record<string, unknown>>).map((row) => {
      const wa = waByCandidate.get(Number(row.candidate_id));
      const risk_signal = predictOfferOutcome({
        status: String(row.status || ""),
        offer_kind: row.offer_kind as string | null,
        ctc_annual: row.ctc_annual as number | string | null,
        expected_salary: row.candidate_expected_salary as number | string | null,
        monthly_stipend: row.monthly_stipend as number | string | null,
        notice_period: row.candidate_notice_period as string | null,
        sent_at: row.sent_at as string | null,
        viewed_at: row.viewed_at as string | null,
        signed_at: row.signed_at as string | null,
        expiry_date: row.expiry_date as string | null,
        last_inbound_whatsapp_at: wa?.last_in ?? null,
        last_outbound_whatsapp_at: wa?.last_out ?? null,
      });
      return {
        ...row,
        offer_ref: formatOfferReference(Number(row.id), row.created_at as string | null),
        approval_steps: Array.isArray(row.approval_steps) ? row.approval_steps : [],
        risk_signal,
      };
    });

    return NextResponse.json({ offers }, { headers: NO_STORE });
  } catch (err) {
    console.error("GET /api/offers error", err);
    return NextResponse.json({ error: "Failed to load offers" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("pipeline.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });
  const user = auth.access;

  const rawBody = await request.json().catch(() => null);
  const parsed = createOfferSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid offer details", details: parsed.error.flatten().fieldErrors },
      { status: 400, headers: NO_STORE }
    );
  }
  const input = parsed.data;

  const branding = await getOfferBrandSettings(false);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const appRes = await client.query(
      `SELECT a.id, a.candidate_id, a.job_id, c.full_name AS candidate_name, c.email AS candidate_email,
              j.title AS job_title, j.company AS job_company, j.location AS job_location, j.employment_type AS job_emp_type
       FROM applications a
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       WHERE a.id = $1 AND ${candidateAccessPredicate("c", "$2")}
       LIMIT 1`,
      [input.application_id, user.user_id]
    );
    if (appRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Application not found or access denied" }, { status: 404, headers: NO_STORE });
    }
    const app = appRes.rows[0] as {
      id: number;
      candidate_id: number;
      job_id: number;
      candidate_name: string;
      candidate_email: string;
      job_title: string;
      job_company: string | null;
      job_location: string | null;
      job_emp_type: string | null;
    };

    // Load template (explicit, internship default, or default active)
    const isInternship = input.offer_kind === "internship";
    type TemplateRow = { id: number; subject_template: string; body_template: string; default_expiry_days: number };
    let templateRow: TemplateRow | null = null;
    if (input.template_id) {
      const tRes = await client.query(
        `SELECT id, subject_template, body_template, default_expiry_days FROM offer_templates WHERE id = $1 AND is_active = TRUE LIMIT 1`,
        [input.template_id]
      );
      if (tRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Offer template not found" }, { status: 404, headers: NO_STORE });
      }
      templateRow = tRes.rows[0] as TemplateRow;
    } else if (!input.custom_body) {
      if (isInternship) {
        const tRes = await client.query(
          `SELECT id, subject_template, body_template, default_expiry_days
           FROM offer_templates WHERE slug = 'aasthix_unpaid_internship' AND is_active = TRUE LIMIT 1`
        );
        templateRow = (tRes.rows[0] as TemplateRow | undefined) ?? null;
      }
      if (!templateRow) {
        const tRes = await client.query(
          `SELECT id, subject_template, body_template, default_expiry_days
           FROM offer_templates WHERE is_active = TRUE
           ORDER BY is_default DESC, id ASC LIMIT 1`
        );
        templateRow = (tRes.rows[0] as TemplateRow | undefined) ?? null;
      }
    }

    // Lock application row so concurrent offer creates never produce duplicate version numbers
    await client.query(`SELECT id FROM applications WHERE id = $1 FOR UPDATE`, [app.id]);
    // Auto-increment version for this application
    const verRes = await client.query(
      `SELECT COALESCE(MAX(version), 0)::int AS max_ver FROM offers WHERE application_id = $1`,
      [app.id]
    );
    const nextVersion = Number((verRes.rows[0] as { max_ver?: number })?.max_ver ?? 0) + 1;

    const expiryDate =
      input.expiry_date ||
      new Date(Date.now() + (templateRow?.default_expiry_days ?? (isInternship ? 3 : 7)) * 86_400_000).toISOString().slice(0, 10);

    const provider = input.esign_provider || getDefaultEsignProvider();
    const designation = input.designation || app.job_title;
    const companyName = input.company_name || app.job_company || "AASTHIX";
    const workLocation = input.work_location ?? app.job_location ?? "India";
    const employmentType = isInternship ? (input.employment_type || "Internship") : (input.employment_type || app.job_emp_type || "Full Time");
    const durationMonths = isInternship ? (input.duration_months ?? 6) : null;
    const endDate = isInternship
      ? (input.end_date || computeEndDateIso(input.joining_date ?? null, durationMonths))
      : null;
    const monthlyStipend =
      isInternship && input.monthly_stipend != null && input.monthly_stipend > 0
        ? input.monthly_stipend
        : null;
    const effectiveCtc = isInternship ? 0 : input.ctc_annual;

    const creatorRes = await client.query(`SELECT full_name FROM users WHERE id = $1 LIMIT 1`, [user.user_id]);
    const creatorName = String((creatorRes.rows[0] as { full_name?: string })?.full_name || "Talent Team");
    const resolvedBreakup = isInternship
      ? {}
      : input.ctc_breakup && Object.keys(input.ctc_breakup).length > 0
        ? input.ctc_breakup
        : buildDefaultBreakupForCtc(effectiveCtc);

    const insRes = await client.query(
      `INSERT INTO offers (
        application_id, candidate_id, job_id, template_id, version,
        offer_kind, duration_months, end_date, monthly_stipend,
        designation, company_name, department, work_location, employment_type,
        currency, ctc_annual, fixed_pay, variable_pay, joining_bonus,
        probation_months, notice_period_days, joining_date, expiry_date,
        signatory_name, signatory_title, notes, esign_provider, status, created_by_user_id,
        candidate_address, ctc_breakup
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9,
        $10, $11, $12, $13, $14,
        $15, $16, $17, $18, $19,
        $20, $21, $22, $23,
        $24, $25, $26, $27, 'draft', $28,
        $29, $30::jsonb
      ) RETURNING *`,
      [
        app.id,
        app.candidate_id,
        app.job_id,
        templateRow?.id ?? null,
        nextVersion,
        input.offer_kind,
        durationMonths,
        endDate,
        monthlyStipend,
        designation,
        companyName,
        input.department ?? null,
        workLocation,
        employmentType,
        input.currency.toUpperCase(),
        effectiveCtc,
        isInternship ? null : (input.fixed_pay ?? null),
        isInternship ? null : (input.variable_pay ?? null),
        isInternship ? null : (input.joining_bonus ?? null),
        isInternship ? 0 : input.probation_months,
        isInternship ? 7 : input.notice_period_days,
        input.joining_date ?? null,
        expiryDate,
        input.signatory_name ?? branding.default_signatory_name ?? creatorName,
        input.signatory_title ?? branding.default_signatory_title ?? "DIRECTOR",
        input.notes ?? null,
        provider,
        user.user_id,
        input.candidate_address ?? workLocation,
        JSON.stringify(resolvedBreakup),
      ]
    );
    const created = insRes.rows[0] as { id: number; created_at: string };

    // Render initial snapshot
    const subjectTpl =
      input.custom_subject ||
      templateRow?.subject_template ||
      (isInternship ? "Internship Offer Letter - {{designation}}" : "Offer of Employment: {{designation}} at {{company_name}}");
    const bodyTpl =
      input.custom_body ||
      templateRow?.body_template ||
      (isInternship
        ? "Dear {{candidate_name}},\n\nWe are pleased to offer you an internship opportunity with {{company_name}} as {{designation}} in our {{department}} team, subject to the terms and conditions set out in this letter and Annexure A."
        : "Dear {{candidate_name}},\n\nWe are pleased to offer you the position of {{designation}} at {{company_name}} with an annual CTC of {{ctc_annual}}.");
    const rendered = renderOfferSnapshot(
      {
        id: created.id,
        created_at: created.created_at,
        candidate_name: app.candidate_name,
        candidate_email: app.candidate_email,
        job_title: app.job_title,
        company_name: companyName,
        designation,
        department: input.department ?? null,
        work_location: workLocation,
        employment_type: employmentType,
        currency: input.currency.toUpperCase(),
        ctc_annual: effectiveCtc,
        fixed_pay: isInternship ? null : (input.fixed_pay ?? null),
        variable_pay: isInternship ? null : (input.variable_pay ?? null),
        joining_bonus: isInternship ? null : (input.joining_bonus ?? null),
        joining_date: input.joining_date ?? null,
        expiry_date: expiryDate,
        probation_months: isInternship ? 0 : input.probation_months,
        notice_period_days: isInternship ? 7 : input.notice_period_days,
        signatory_name: input.signatory_name ?? branding.default_signatory_name ?? creatorName,
        signatory_title: input.signatory_title ?? branding.default_signatory_title ?? "DIRECTOR",
      },
      subjectTpl,
      bodyTpl
    );

    await client.query(`UPDATE offers SET rendered_subject = $2, rendered_body = $3 WHERE id = $1`, [
      created.id,
      rendered.subject,
      rendered.body,
    ]);

    // Approval chain (provided or default 2-step: HR -> Workspace Owner)
    const steps =
      input.approval_steps && input.approval_steps.length > 0
        ? input.approval_steps
        : [
            { step_label: "Admin Review", approver_role: "admin", approver_user_id: null },
            { step_label: "Executive Approval", approver_role: "workspace_owner", approver_user_id: null },
          ];

    for (let i = 0; i < steps.length; i++) {
      await client.query(
        `INSERT INTO offer_approval_steps (offer_id, step_order, step_label, approver_role, approver_user_id, status)
         VALUES ($1, $2, $3, $4, $5, 'waiting')`,
        [created.id, i + 1, steps[i].step_label, steps[i].approver_role ?? null, steps[i].approver_user_id ?? null]
      );
    }

    await client.query(
      `INSERT INTO offer_events (offer_id, event_type, actor_user_id, actor_label, message, metadata)
       VALUES ($1, 'created', $2, $3, $4, $5::jsonb)`,
      [
        created.id,
        user.user_id,
        creatorName,
        `Created ${isInternship ? "internship " : ""}offer v${nextVersion} (${formatOfferReference(created.id, created.created_at)})`,
        JSON.stringify({
          version: nextVersion,
          offer_kind: input.offer_kind,
          duration_months: durationMonths,
          monthly_stipend: monthlyStipend,
          ctc_annual: effectiveCtc,
          currency: input.currency.toUpperCase(),
        }),
      ]
    );

    await client.query("COMMIT");

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "offer.created",
      metadata: { offer_id: Number(created.id), application_id: app.id, candidate_id: app.candidate_id, version: nextVersion },
    });

    const details = await getOfferWithDetails(Number(created.id));
    return NextResponse.json(details, { status: 201, headers: NO_STORE });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("POST /api/offers error", err);
    return NextResponse.json({ error: "Failed to create offer" }, { status: 500, headers: NO_STORE });
  } finally {
    client.release();
  }
}
