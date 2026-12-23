import { NextResponse } from "next/server";
import { getAuthAccess, requirePermission } from "@/lib/rbac";
import { query } from "@/lib/db";
import { createCorrectionRequest, listCorrectionRequests, decideCorrectionRequest } from "@/lib/hrms/attendanceRules";
import { createHrmsNotification } from "@/lib/hrms/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function canViewCorrections(access: NonNullable<Awaited<ReturnType<typeof getAuthAccess>>>) {
  if (access.role === "admin" || access.role === "workspace_owner") return true;
  return Boolean(access.permissions["attendance_corrections.manage"] || access.permissions["attendance.view_self"]);
}

function canCreateCorrection(access: NonNullable<Awaited<ReturnType<typeof getAuthAccess>>>) {
  if (access.role === "admin" || access.role === "workspace_owner") return true;
  return Boolean(access.permissions["attendance.manage_self"] || access.permissions["attendance_corrections.manage"]);
}

function isFullCorrectionManager(access: NonNullable<Awaited<ReturnType<typeof getAuthAccess>>>) {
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
  if (!canViewCorrections(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const requests = await listCorrectionRequests(access.user_id, access.role, access.permissions);
  return NextResponse.json({ requests });
}

export async function POST(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canCreateCorrection(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = (await request.json().catch(() => null)) as
    | {
        attendanceDate?: string;
        requestedCheckIn?: string | null;
        requestedCheckOut?: string | null;
        reason?: string;
      }
    | null;
  if (!body) return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  if (!body.attendanceDate) return NextResponse.json({ error: "Attendance date is required." }, { status: 400 });
  if (!body.reason?.trim()) return NextResponse.json({ error: "Reason is required." }, { status: 400 });
  try {
    const mgrRes = await query(`SELECT reporting_manager_user_id FROM users WHERE id = $1 LIMIT 1`, [access.user_id]);
    const managerUserId = mgrRes.rows[0]?.reporting_manager_user_id ? Number(mgrRes.rows[0].reporting_manager_user_id) : null;
    const id = await createCorrectionRequest({
      userId: access.user_id,
      attendanceDate: body.attendanceDate,
      requestedCheckIn: body.requestedCheckIn || null,
      requestedCheckOut: body.requestedCheckOut || null,
      reason: body.reason.trim(),
      managerUserId,
    });
    return NextResponse.json({
      id,
      operation_status: "success",
      user_message: "Attendance correction submitted.",
    });
  } catch (error) {
    console.error("POST /api/hrms/attendance-corrections", error);
    return NextResponse.json({ error: "Failed to submit correction request." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requirePermission("attendance_corrections.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = (await request.json().catch(() => null)) as
    | { id?: number; decision?: "approved" | "rejected"; decisionNote?: string | null }
    | null;
  const reqId = Number(body?.id || 0);
  if (!Number.isInteger(reqId) || reqId <= 0 || !(body?.decision === "approved" || body?.decision === "rejected")) {
    return NextResponse.json({ error: "Valid request id and decision (approved/rejected) are required." }, { status: 400 });
  }
  try {
    const existingRes = await query(
      `SELECT c.id, c.user_id, c.manager_user_id, c.status, c.attendance_date::text, u.reporting_manager_user_id
       FROM attendance_corrections c JOIN users u ON u.id = c.user_id WHERE c.id = $1 LIMIT 1`,
      [reqId],
    );
    const existing = existingRes.rows[0] as any;
    if (!existing) return NextResponse.json({ error: "Correction request not found." }, { status: 404 });
    if (Number(existing.user_id) === auth.access.user_id) {
      return NextResponse.json({ error: "You cannot approve or reject your own correction request." }, { status: 403 });
    }
    const isDirectManager =
      Number(existing.manager_user_id || 0) === auth.access.user_id ||
      Number(existing.reporting_manager_user_id || 0) === auth.access.user_id;
    if (!isFullCorrectionManager(auth.access) && !isDirectManager) {
      return NextResponse.json({ error: "You can only decide corrections for your direct reports." }, { status: 403 });
    }
    if (existing.status !== "pending") {
      return NextResponse.json({ error: "Correction request is already decided." }, { status: 409 });
    }
    if (body.decision === "approved") {
      const dt = new Date(`${String(existing.attendance_date).slice(0, 10)}T00:00:00Z`);
      const pr = await query(`SELECT status FROM payroll_runs WHERE month = $1 AND year = $2 LIMIT 1`, [dt.getUTCMonth() + 1, dt.getUTCFullYear()]);
      if (["approved", "locked"].includes(String(pr.rows[0]?.status || ""))) {
        return NextResponse.json({ error: "Cannot approve attendance corrections in an approved or locked payroll month." }, { status: 409 });
      }
    }
    await decideCorrectionRequest({
      id: reqId,
      decision: body.decision,
      decisionNote: body.decisionNote || null,
      decidedByUserId: auth.access.user_id,
    });
    await createHrmsNotification({
      userId: Number(existing.user_id),
      category: "attendance_correction",
      title: `Attendance correction ${body.decision}`,
      body: `Your attendance correction for ${String(existing.attendance_date).slice(0, 10)} was ${body.decision}.`,
      href: "/attendance",
    });
    return NextResponse.json({
      operation_status: "success",
      user_message: `Correction ${body.decision}.`,
    });
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "CORRECTION_ALREADY_DECIDED") {
      return NextResponse.json({ error: "Correction request is already decided." }, { status: 409 });
    }
    console.error("PATCH /api/hrms/attendance-corrections", error);
    return NextResponse.json({ error: "Failed to decide correction request." }, { status: 500 });
  }
}
