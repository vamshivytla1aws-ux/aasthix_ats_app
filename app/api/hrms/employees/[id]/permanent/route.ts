import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { getAuthAccess } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";
import {
  executePermanentEmployeeDelete,
  inspectEmployeeDeleteBlockers,
  isPermanentDeleteAllowedRole,
} from "@/lib/hrms/employeePermanentDelete";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, context: { params: { id: string } }) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  if (!isPermanentDeleteAllowedRole(access.role)) {
    return NextResponse.json(
      { error: "Only administrators and workspace owners can permanently delete employees." },
      { status: 403, headers: NO_STORE },
    );
  }

  const employeeId = parsePositiveInt(context.params.id);
  if (!employeeId) {
    return NextResponse.json({ error: "Invalid employee id." }, { status: 400, headers: NO_STORE });
  }

  try {
    const inspection = await inspectEmployeeDeleteBlockers(pool, {
      employeeId,
      actorUserId: access.user_id,
      actorRole: access.role,
    });
    if (!inspection) {
      return NextResponse.json({ error: "Employee not found." }, { status: 404, headers: NO_STORE });
    }
    return NextResponse.json(inspection, { headers: NO_STORE });
  } catch (error) {
    console.error("GET /api/hrms/employees/[id]/permanent failed", error);
    return NextResponse.json(
      { error: "Failed to check employee deletion eligibility." },
      { status: 500, headers: NO_STORE },
    );
  }
}

export async function DELETE(request: Request, context: { params: { id: string } }) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  if (!isPermanentDeleteAllowedRole(access.role)) {
    return NextResponse.json(
      { error: "Only administrators and workspace owners can permanently delete employees." },
      { status: 403, headers: NO_STORE },
    );
  }

  const employeeId = parsePositiveInt(context.params.id);
  if (!employeeId) {
    return NextResponse.json({ error: "Invalid employee id." }, { status: 400, headers: NO_STORE });
  }

  const body = (await request.json().catch(() => null)) as {
    confirmEmail?: unknown;
    purgeLinkedRecords?: unknown;
  } | null;
  const confirmEmail = typeof body?.confirmEmail === "string" ? body.confirmEmail : "";
  const purgeLinkedRecords = body?.purgeLinkedRecords === true;

  const client = await pool.connect();
  try {
    const result = await executePermanentEmployeeDelete(client, {
      employeeId,
      actorUserId: access.user_id,
      actorRole: access.role,
      confirmEmail,
      purgeLinkedRecords,
    });
    if (!result.ok) {
      return NextResponse.json(
        {
          operation_status: "blocked",
          code: result.code,
          error: result.message,
          user_message: result.message,
          blockers: result.blockers ?? [],
        },
        { status: result.status, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      {
        operation_status: "success",
        user_message: `Permanently deleted ${result.deleted.full_name} (${result.deleted.email}).`,
        deleted: result.deleted,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error("DELETE /api/hrms/employees/[id]/permanent failed", error);
    return NextResponse.json(
      { error: "Failed to permanently delete employee." },
      { status: 500, headers: NO_STORE },
    );
  } finally {
    client.release();
  }
}
