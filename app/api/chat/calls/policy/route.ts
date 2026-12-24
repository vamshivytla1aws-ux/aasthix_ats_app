import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireAdmin, requirePermission } from "@/lib/rbac";
import { getChatCallPolicy } from "@/lib/chatCallGovernance";
import { writeAuditLog } from "@/lib/auditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const START_SCOPES = new Set(["all", "manager_plus", "admin_plus"]);
const SHARE_SCOPES = new Set(["all", "host_only", "host_manager"]);

export async function GET() {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const policy = await getChatCallPolicy();
    return NextResponse.json({ operation_status: "success", policy });
  } catch (error) {
    console.error("[chat-call] policy_get_error", error);
    return NextResponse.json({ operation_status: "error", error: "Failed to load call policy." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const gate = await requireAdmin();
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ operation_status: "blocked", error: "Invalid JSON body." }, { status: 400 });
    }

    const callStartScope = String(body.call_start_scope || "").trim();
    const callShareScope = String(body.call_share_scope || "").trim();
    if (!START_SCOPES.has(callStartScope)) {
      return NextResponse.json({ operation_status: "blocked", error: "Invalid call_start_scope." }, { status: 400 });
    }
    if (!SHARE_SCOPES.has(callShareScope)) {
      return NextResponse.json({ operation_status: "blocked", error: "Invalid call_share_scope." }, { status: 400 });
    }

    const rawMax = Number(body.max_call_participants);
    if (!Number.isFinite(rawMax) || !Number.isInteger(rawMax) || rawMax < 2 || rawMax > 200) {
      return NextResponse.json(
        { operation_status: "blocked", error: "max_call_participants must be a whole number between 2 and 200." },
        { status: 400 }
      );
    }
    const allowExternalLiveCalls = Boolean(body.allow_external_live_calls);

    const upd = await query(
      `UPDATE chat_policies
       SET call_start_scope = $1,
           call_share_scope = $2,
           max_call_participants = $3,
           allow_external_live_calls = $4,
           updated_by = $5,
           updated_at = NOW()
       WHERE id = (SELECT id FROM chat_policies ORDER BY id DESC LIMIT 1)
       RETURNING id`,
      [callStartScope, callShareScope, rawMax, allowExternalLiveCalls, access.user_id]
    );
    if (!upd.rowCount) {
      return NextResponse.json(
        { operation_status: "error", error: "Chat policy record not initialized." },
        { status: 503 }
      );
    }

    await writeAuditLog({
      actorUserId: access.user_id,
      action: "chat.call.policy.updated",
      metadata: {
        call_start_scope: callStartScope,
        call_share_scope: callShareScope,
        max_call_participants: rawMax,
        allow_external_live_calls: allowExternalLiveCalls,
      },
    }).catch(() => {});

    return NextResponse.json({
      operation_status: "success",
      user_message: "Call policy updated.",
      policy: {
        call_start_scope: callStartScope,
        call_share_scope: callShareScope,
        max_call_participants: rawMax,
        allow_external_live_calls: allowExternalLiveCalls,
      },
    });
  } catch (error) {
    console.error("[chat-call] policy_put_error", error);
    return NextResponse.json({ operation_status: "error", error: "Failed to update call policy." }, { status: 500 });
  }
}
