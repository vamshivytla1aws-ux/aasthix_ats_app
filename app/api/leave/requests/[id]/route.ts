import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { cancelLeaveRequest, decideLeaveRequest } from "@/lib/leave";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseId(id: string) {
  const value = Number(id);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export async function PATCH(request: Request, context: { params: { id: string } }) {
  const id = parseId(context.params.id);
  if (!id) return NextResponse.json({ error: "Invalid leave request id." }, { status: 400 });

  const body = (await request.json().catch(() => null)) as { decision?: string; note?: string | null } | null;
  const decision = (body?.decision || "").toLowerCase();

  if (decision === "cancelled") {
    const auth = await requirePermission("leave.view_self");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    try {
      const updated = await cancelLeaveRequest({
        actorUserId: auth.access.user_id,
        requestId: id,
        note: body?.note || null,
      });
      return NextResponse.json({
        request: updated,
        operation_status: "success",
        user_message: "Leave request cancelled.",
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to cancel leave request.";
      const status = /only cancel your own/i.test(msg) ? 403 : 400;
      return NextResponse.json(
        { error: msg, operation_status: "error", user_message: msg },
        { status },
      );
    }
  }

  const auth = await requirePermission("leave.approve_team");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    if (decision !== "approved" && decision !== "rejected") {
      return NextResponse.json({ error: "Decision must be approved, rejected, or cancelled." }, { status: 400 });
    }
    const updated = await decideLeaveRequest({
      actorUserId: auth.access.user_id,
      actorRole: auth.access.role,
      canApproveAll: auth.access.permissions["leave.manage_policy"] === true,
      requestId: id,
      decision,
      note: body?.note || null,
    });
    return NextResponse.json({
      request: updated,
      operation_status: "success",
      user_message: `Leave request ${decision}.`,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to update leave request.",
        operation_status: "error",
        user_message: "Leave decision failed.",
      },
      { status: 400 },
    );
  }
}
