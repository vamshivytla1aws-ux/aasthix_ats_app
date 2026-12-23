import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getAuthAccess, requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const role = String(access.role || "").toLowerCase();
  const canViewAll =
    role === "admin" ||
    role === "workspace_owner" ||
    access.permissions["employee_directory.view_all"] === true;

  try {
    const res = await query(
      `SELECT a.*, u.full_name AS assigned_to_name, u.email AS assigned_to_email
       FROM hrms_assets a
       LEFT JOIN users u ON u.id = a.assigned_to_user_id
       ${canViewAll ? "" : "WHERE a.assigned_to_user_id = $1"}
       ORDER BY a.created_at DESC, a.id DESC`,
      canViewAll ? [] : [access.user_id],
    );
    return NextResponse.json(
      {
        assets: res.rows || [],
        can_manage: canViewAll && (role === "admin" || role === "workspace_owner" || access.permissions["employee_directory.manage"] === true),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err: any) {
    if (err?.code === "42P01") return NextResponse.json({ assets: [], can_manage: false, migration_required: true });
    console.error("GET /api/hrms/assets", err);
    return NextResponse.json({ error: "Failed to load assets." }, { status: 500 });
  }
}

async function assertActiveAssignee(userId: number) {
  const res = await query(
    `SELECT id FROM users WHERE id = $1 AND COALESCE(is_active, TRUE) = TRUE AND COALESCE(employment_status, 'active') = 'active' LIMIT 1`,
    [userId],
  );
  return Boolean(res.rowCount);
}

export async function POST(request: Request) {
  const auth = await requirePermission("employee_directory.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await request.json().catch(() => null)) as {
    asset_tag?: string;
    name?: string;
    category?: string;
    serial_number?: string;
    assigned_to_user_id?: number | null;
    purchase_date?: string | null;
    cost_inr?: number | null;
    notes?: string;
  } | null;

  const assetTag = String(body?.asset_tag || "").trim().slice(0, 64);
  const name = String(body?.name || "").trim().slice(0, 140);
  const category = ["laptop", "monitor", "phone", "accessory", "software", "other"].includes(String(body?.category || ""))
    ? String(body?.category)
    : "laptop";
  if (!assetTag || !name) {
    return NextResponse.json({ error: "Asset tag and name are required." }, { status: 400 });
  }

  const cost = body?.cost_inr != null && body.cost_inr !== ("" as unknown) ? Number(body.cost_inr) : null;
  if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > 100_000_000)) {
    return NextResponse.json({ error: "Asset cost must be a non-negative number." }, { status: 400 });
  }

  const assignedId = body?.assigned_to_user_id ? Number(body.assigned_to_user_id) : null;
  if (assignedId !== null && (!Number.isInteger(assignedId) || assignedId <= 0 || !(await assertActiveAssignee(assignedId)))) {
    return NextResponse.json({ error: "Assigned employee must be an active user." }, { status: 400 });
  }
  const status = assignedId ? "assigned" : "available";

  try {
    const ins = await query(
      `INSERT INTO hrms_assets
         (asset_tag, name, category, serial_number, status, assigned_to_user_id, assigned_at, purchase_date, cost_inr, notes, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6::bigint, CASE WHEN $6::bigint IS NOT NULL THEN NOW() ELSE NULL END, $7::date, $8, $9, $10)
       RETURNING *`,
      [
        assetTag,
        name,
        category,
        body?.serial_number?.trim() || null,
        status,
        assignedId,
        body?.purchase_date || null,
        cost,
        body?.notes?.trim() || null,
        auth.access.user_id,
      ],
    );
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.asset.created",
      metadata: { asset_id: ins.rows[0]?.id, asset_tag: assetTag, assigned_to_user_id: assignedId },
    });
    return NextResponse.json({ asset: ins.rows[0] }, { status: 201 });
  } catch (err: any) {
    if (err?.code === "23505") {
      return NextResponse.json({ error: "Asset tag already exists." }, { status: 409 });
    }
    console.error("POST /api/hrms/assets", err);
    return NextResponse.json({ error: "Failed to add asset." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requirePermission("employee_directory.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await request.json().catch(() => null)) as {
    id?: number;
    status?: string;
    assigned_to_user_id?: number | null;
    notes?: string;
  } | null;
  const id = Number(body?.id || 0);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Valid asset id is required." }, { status: 400 });

  const nextStatus = ["available", "assigned", "maintenance", "retired"].includes(String(body?.status || ""))
    ? String(body?.status)
    : undefined;
  const assigneeProvided = body !== null && "assigned_to_user_id" in body;
  const nextAssignee = body?.assigned_to_user_id ? Number(body.assigned_to_user_id) : null;

  try {
    if (assigneeProvided && nextAssignee !== null && (!Number.isInteger(nextAssignee) || nextAssignee <= 0 || !(await assertActiveAssignee(nextAssignee)))) {
      return NextResponse.json({ error: "Assigned employee must be an active user." }, { status: 400 });
    }
    if (nextStatus === "available" && nextAssignee !== null) {
      return NextResponse.json({ error: "An available asset cannot remain assigned to an employee." }, { status: 400 });
    }
    const clearAssignee = nextStatus === "available" || nextStatus === "retired";
    const effectiveAssigneeProvided = assigneeProvided || clearAssignee;
    const effectiveAssignee = clearAssignee && !nextAssignee ? null : nextAssignee;

    const upd = await query(
      `UPDATE hrms_assets
       SET status = COALESCE($2, CASE WHEN $3::boolean AND $4::bigint IS NOT NULL THEN 'assigned' WHEN $3::boolean AND $4::bigint IS NULL THEN 'available' ELSE status END),
           assigned_to_user_id = CASE WHEN $3::boolean THEN $4::bigint ELSE assigned_to_user_id END,
           assigned_at = CASE WHEN $3::boolean AND $4::bigint IS NOT NULL THEN NOW() ELSE assigned_at END,
           returned_at = CASE WHEN $3::boolean AND $4::bigint IS NULL THEN NOW() ELSE returned_at END,
           notes = COALESCE($5, notes),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, nextStatus ?? null, effectiveAssigneeProvided, effectiveAssignee, body?.notes ?? null],
    );
    if (!upd.rowCount) return NextResponse.json({ error: "Asset not found." }, { status: 404 });
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.asset.updated",
      metadata: { asset_id: id, status: upd.rows[0].status, assigned_to_user_id: upd.rows[0].assigned_to_user_id },
    });
    return NextResponse.json({ asset: upd.rows[0] });
  } catch (err) {
    console.error("PATCH /api/hrms/assets", err);
    return NextResponse.json({ error: "Failed to update asset." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requirePermission("employee_directory.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const id = Number(new URL(request.url).searchParams.get("id") || 0);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid asset id" }, { status: 400 });
  try {
    const del = await query(`DELETE FROM hrms_assets WHERE id = $1 RETURNING id, asset_tag`, [id]);
    if (!del.rowCount) return NextResponse.json({ error: "Asset not found." }, { status: 404 });
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.asset.deleted",
      metadata: { asset_id: id, asset_tag: del.rows[0].asset_tag },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/hrms/assets", err);
    return NextResponse.json({ error: "Failed to delete asset." }, { status: 500 });
  }
}
