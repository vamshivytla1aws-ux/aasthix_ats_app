import { NextResponse } from "next/server";
import { getAuthAccess, requirePermission } from "@/lib/rbac";
import { query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { createHrmsNotification } from "@/lib/hrms/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function canViewWfh(access: NonNullable<Awaited<ReturnType<typeof getAuthAccess>>>) {
  if (access.role === "admin" || access.role === "workspace_owner") return true;
  return Boolean(access.permissions["wfh.manage"] || access.permissions["attendance.manage_self"]);
}

function canCreateWfh(access: NonNullable<Awaited<ReturnType<typeof getAuthAccess>>>) {
  if (access.role === "admin" || access.role === "workspace_owner") return true;
  return Boolean(access.permissions["attendance.manage_self"] || access.permissions["wfh.manage"]);
}

function isFullWfhManager(access: NonNullable<Awaited<ReturnType<typeof getAuthAccess>>>) {
  const role = String(access.role || "").toLowerCase();
  return (
    role === "admin" ||
    role === "workspace_owner" ||
    role === "hr" ||
    access.permissions["attendance.view_all"] === true
  );
}

export async function GET() {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canViewWfh(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const values: number[] = [];
  let where = "";
  const normalizedRole = String(access.role || "").toLowerCase();
  const hasAll = isFullWfhManager(access);
  const hasTeam =
    normalizedRole === "hiring_manager" ||
    normalizedRole === "manager" ||
    access.permissions["wfh.manage"] === true ||
    access.permissions["attendance.view_team"] === true;

  if (hasAll) {
    where = "";
  } else if (hasTeam) {
    where = "WHERE (w.manager_user_id = $1 OR u.reporting_manager_user_id = $1 OR w.user_id = $1)";
    values.push(access.user_id);
  } else {
    where = "WHERE w.user_id = $1";
    values.push(access.user_id);
  }
  const res = await query(
    `
      SELECT w.*, COALESCE(u.full_name, '') AS user_name
      FROM wfh_requests w
      JOIN users u ON u.id = w.user_id
      ${where}
      ORDER BY w.created_at DESC
    `,
    values,
  );
  return NextResponse.json({ requests: res.rows });
}

export async function POST(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canCreateWfh(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = (await request.json().catch(() => null)) as
    | { fromDate?: string; toDate?: string; reason?: string }
    | null;
  if (!body || !body.fromDate || !body.toDate || !body.reason?.trim()) {
    return NextResponse.json({ error: "fromDate, toDate, and reason are required." }, { status: 400 });
  }
  if (body.toDate < body.fromDate) {
    return NextResponse.json({ error: "toDate must be on or after fromDate." }, { status: 400 });
  }
  try {
    const mgrRes = await query(`SELECT reporting_manager_user_id FROM users WHERE id = $1 LIMIT 1`, [access.user_id]);
    const managerUserId = mgrRes.rows[0]?.reporting_manager_user_id ? Number(mgrRes.rows[0].reporting_manager_user_id) : null;
    await query(
      `
        INSERT INTO wfh_requests
        (user_id, from_date, to_date, reason, manager_user_id, status, created_at, updated_at)
        VALUES ($1,$2::date,$3::date,$4,$5,'pending',NOW(),NOW())
      `,
      [access.user_id, body.fromDate, body.toDate, body.reason.trim(), managerUserId],
    );
    await writeAuditLog({
      actorUserId: access.user_id,
      action: "hrms.wfh.requested",
      metadata: { from_date: body.fromDate, to_date: body.toDate },
    });
    return NextResponse.json({ operation_status: "success", user_message: "WFH request submitted." });
  } catch (error) {
    console.error("POST /api/hrms/wfh-requests", error);
    return NextResponse.json({ error: "Failed to submit WFH request." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requirePermission("wfh.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = (await request.json().catch(() => null)) as { id?: number; decision?: "approved" | "rejected"; note?: string | null } | null;
  const reqId = Number(body?.id || 0);
  if (!Number.isInteger(reqId) || reqId <= 0 || !(body?.decision === "approved" || body?.decision === "rejected")) {
    return NextResponse.json({ error: "id and valid decision are required." }, { status: 400 });
  }
  try {
    const existingRes = await query(
      `SELECT w.id, w.user_id, w.manager_user_id, w.status, w.from_date::text, w.to_date::text, u.reporting_manager_user_id
       FROM wfh_requests w JOIN users u ON u.id = w.user_id WHERE w.id = $1 LIMIT 1`,
      [reqId],
    );
    const existing = existingRes.rows[0] as any;
    if (!existing) return NextResponse.json({ error: "WFH request not found." }, { status: 404 });
    if (Number(existing.user_id) === auth.access.user_id) {
      return NextResponse.json({ error: "You cannot approve or reject your own WFH request." }, { status: 403 });
    }
    const isDirectManager =
      Number(existing.manager_user_id || 0) === auth.access.user_id ||
      Number(existing.reporting_manager_user_id || 0) === auth.access.user_id;
    if (!isFullWfhManager(auth.access) && !isDirectManager) {
      return NextResponse.json({ error: "You can only decide WFH requests for your direct reports." }, { status: 403 });
    }
    if (existing.status !== "pending") {
      return NextResponse.json({ error: "WFH request is already decided." }, { status: 409 });
    }

    const upd = await query(
      `
        UPDATE wfh_requests
        SET status = $2, decision_note = $3, decided_by_user_id = $4, decided_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
        RETURNING id
      `,
      [reqId, body.decision, body.note?.trim() || null, auth.access.user_id],
    );
    if (!upd.rowCount) return NextResponse.json({ error: "WFH request was already decided." }, { status: 409 });
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "hrms.wfh.decided",
      metadata: { request_id: reqId, decision: body.decision },
    });
    await createHrmsNotification({
      userId: Number(existing.user_id),
      category: "wfh",
      title: `WFH request ${body.decision}`,
      body: `Your WFH request (${String(existing.from_date).slice(0, 10)} to ${String(existing.to_date).slice(0, 10)}) was ${body.decision}.`,
      href: "/attendance",
    });
    return NextResponse.json({ operation_status: "success", user_message: `WFH request ${body.decision}.` });
  } catch (error) {
    console.error("PATCH /api/hrms/wfh-requests", error);
    return NextResponse.json({ error: "Failed to decide WFH request." }, { status: 500 });
  }
}
