import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { publishChatEvent } from "@/lib/chat/realtimeBus";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isAdminRole(role: string | null | undefined): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  return normalized === "admin" || normalized === "workspace_owner" || normalized === "owner";
}

export async function PATCH(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const convId = parsePositiveInt(params.id);
    if (!convId) return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });

    const convRes = await query(
      `SELECT id, name, type, created_by FROM conversations WHERE id = $1 LIMIT 1`,
      [convId]
    );
    const conv = convRes.rows[0] as
      | { id: number; name: string | null; type: string; created_by: number | null }
      | undefined;
    if (!conv) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    if (conv.type !== "group") {
      return NextResponse.json({ error: "Only group conversations can be renamed." }, { status: 400 });
    }

    const memberCheck = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [convId, access.user_id]
    );
    const isAdmin = isAdminRole(access.role);
    const isCreator = Number(conv.created_by || 0) === Number(access.user_id);
    if (!memberCheck.rowCount && !isAdmin) {
      return NextResponse.json({ error: "Not a member of this conversation" }, { status: 403 });
    }
    if (!isCreator && !isAdmin) {
      return NextResponse.json({ error: "Only the group creator or an admin can rename this group." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const name = String((body as { name?: unknown } | null)?.name ?? "").trim();
    if (!name || name.length > 120) {
      return NextResponse.json({ error: "Group name must be between 1 and 120 characters." }, { status: 400 });
    }

    const upd = await query(
      `UPDATE conversations SET name = $1, updated_at = NOW() WHERE id = $2 RETURNING id, name, type, updated_at`,
      [name, convId]
    );
    if (!upd.rowCount) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    publishChatEvent("conversation.updated", convId, { name });
    await writeAuditLog({
      actorUserId: access.user_id,
      action: "chat.conversation.renamed",
      metadata: { conversation_id: convId, name },
    }).catch(() => {});

    return NextResponse.json({
      conversation: upd.rows[0],
      operation_status: "success",
      user_message: "Group renamed.",
    });
  } catch (error) {
    console.error("chat/conversations/[id] PATCH", error);
    return NextResponse.json({ error: "Failed to rename group" }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const convId = parsePositiveInt(params.id);
    if (!convId) return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });

    const convRes = await query(
      `SELECT id, name, type, created_by FROM conversations WHERE id = $1 LIMIT 1`,
      [convId]
    );
    const conv = convRes.rows[0] as
      | { id: number; name: string | null; type: string; created_by: number | null }
      | undefined;
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const memberCheck = await query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
      [convId, access.user_id]
    );
    const isAdmin = isAdminRole(access.role);
    if (!memberCheck.rowCount && !isAdmin) {
      return NextResponse.json({ error: "Not a member of this conversation" }, { status: 403 });
    }

    const isCreator = Number(conv.created_by || 0) === Number(access.user_id);
    if (conv.type === "group") {
      if (!isCreator && !isAdmin) {
        return NextResponse.json(
          { error: "Only the group creator or an admin can delete this group." },
          { status: 403 }
        );
      }
    } else if (!isAdmin) {
      return NextResponse.json(
        { error: "Direct conversations can only be deleted by an admin." },
        { status: 403 }
      );
    }

    const del = await query(`DELETE FROM conversations WHERE id = $1 RETURNING id`, [convId]);
    if (!del.rowCount) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    publishChatEvent("conversation.updated", convId, { action: "deleted" });

    await writeAuditLog({
      actorUserId: access.user_id,
      action: "chat.conversation.deleted",
      metadata: { conversation_id: convId, type: conv.type, name: conv.name },
    }).catch(() => {});

    return NextResponse.json({
      operation_status: "success",
      user_message: conv.type === "group" ? "Group deleted." : "Conversation deleted.",
    });
  } catch (error) {
    console.error("chat/conversations/[id] DELETE", error);
    return NextResponse.json({ error: "Failed to delete conversation" }, { status: 500 });
  }
}
