import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { findUnknownMergeFields, OFFER_MERGE_FIELDS } from "@/lib/offers/templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const createTemplateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  employment_type: z.string().trim().min(2).max(60).default("Full Time"),
  subject_template: z.string().trim().min(4).max(240),
  body_template: z.string().trim().min(10).max(30_000),
  default_expiry_days: z.coerce.number().int().min(1).max(90).default(7),
  is_default: z.boolean().default(false),
});

function toSlug(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  return `${base || "offer_template"}_${Date.now().toString(36).slice(-4)}`;
}

export async function GET() {
  const auth = await requirePermission("pipeline.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  try {
    const res = await query(
      `SELECT id, slug, name, employment_type, subject_template, body_template, default_expiry_days,
              is_default, is_active, created_at, updated_at
       FROM offer_templates
       WHERE is_active = TRUE
       ORDER BY is_default DESC, id ASC`
    );
    return NextResponse.json({ templates: res.rows, merge_fields: OFFER_MERGE_FIELDS }, { headers: NO_STORE });
  } catch (err) {
    console.error("GET /api/offer-templates error", err);
    return NextResponse.json({ error: "Failed to load offer templates" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const parsed = createTemplateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid template payload" }, { status: 400, headers: NO_STORE });
  }
  const input = parsed.data;
  const unknown = [
    ...new Set([
      ...findUnknownMergeFields(input.subject_template),
      ...findUnknownMergeFields(input.body_template),
    ]),
  ];

  if (input.is_default) {
    await query(`UPDATE offer_templates SET is_default = FALSE WHERE is_default = TRUE`);
  }

  const res = await query(
    `INSERT INTO offer_templates (
      slug, name, employment_type, subject_template, body_template,
      default_expiry_days, is_default, is_active, created_by_user_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8)
    RETURNING *`,
    [
      toSlug(input.name),
      input.name,
      input.employment_type,
      input.subject_template,
      input.body_template,
      input.default_expiry_days,
      input.is_default,
      auth.access.user_id,
    ]
  );

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "offer_template.created",
    metadata: { template_id: Number((res.rows[0] as { id: number }).id), name: input.name },
  });

  return NextResponse.json({ template: res.rows[0], unknown_merge_fields: unknown }, { status: 201, headers: NO_STORE });
}
