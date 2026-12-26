import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { findUnknownMergeFields } from "@/lib/offers/templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const updateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  employment_type: z.string().trim().min(2).max(60).optional(),
  subject_template: z.string().trim().min(4).max(240).optional(),
  body_template: z.string().trim().min(10).max(30_000).optional(),
  default_expiry_days: z.coerce.number().int().min(1).max(90).optional(),
  is_default: z.boolean().optional(),
  is_active: z.boolean().optional(),
});

export async function PATCH(request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const id = parsePositiveInt(context.params.id);
  if (!id) return NextResponse.json({ error: "Invalid template id" }, { status: 400, headers: NO_STORE });

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid update payload" }, { status: 400, headers: NO_STORE });
  }
  const input = parsed.data;

  if (input.is_default === true) {
    await query(`UPDATE offer_templates SET is_default = FALSE WHERE id <> $1`, [id]);
  }

  const updates: string[] = [];
  const params: unknown[] = [id];
  const push = (col: string, val: unknown) => {
    params.push(val);
    updates.push(`${col} = $${params.length}`);
  };

  if (input.name !== undefined) push("name", input.name);
  if (input.employment_type !== undefined) push("employment_type", input.employment_type);
  if (input.subject_template !== undefined) push("subject_template", input.subject_template);
  if (input.body_template !== undefined) push("body_template", input.body_template);
  if (input.default_expiry_days !== undefined) push("default_expiry_days", input.default_expiry_days);
  if (input.is_default !== undefined) push("is_default", input.is_default);
  if (input.is_active !== undefined) push("is_active", input.is_active);

  if (updates.length === 0) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400, headers: NO_STORE });
  }
  updates.push("updated_at = NOW()");

  const res = await query(`UPDATE offer_templates SET ${updates.join(", ")} WHERE id = $1 RETURNING *`, params);
  if (res.rowCount === 0) {
    return NextResponse.json({ error: "Template not found" }, { status: 404, headers: NO_STORE });
  }

  const row = res.rows[0] as { subject_template: string; body_template: string };
  const unknown = [
    ...new Set([
      ...findUnknownMergeFields(row.subject_template),
      ...findUnknownMergeFields(row.body_template),
    ]),
  ];

  await writeAuditLog({ actorUserId: auth.access.user_id, action: "offer_template.updated", metadata: { template_id: id } });
  return NextResponse.json({ template: row, unknown_merge_fields: unknown }, { headers: NO_STORE });
}

export async function DELETE(_request: Request, context: { params: { id: string } }) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const id = parsePositiveInt(context.params.id);
  if (!id) return NextResponse.json({ error: "Invalid template id" }, { status: 400, headers: NO_STORE });

  const res = await query(`UPDATE offer_templates SET is_active = FALSE, is_default = FALSE, updated_at = NOW() WHERE id = $1 RETURNING id`, [id]);
  if (res.rowCount === 0) return NextResponse.json({ error: "Template not found" }, { status: 404, headers: NO_STORE });

  await writeAuditLog({ actorUserId: auth.access.user_id, action: "offer_template.archived", metadata: { template_id: id } });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
