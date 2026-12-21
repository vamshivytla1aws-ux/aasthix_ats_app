import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/chat/users/[id]/profile
 * Returns safe Teams-style directory profile fields for a colleague who shares
 * a chat conversation with the signed-in user (never exposes secrets/payroll).
 */
export async function GET(
  _request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePermission("chat.view");
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const access = gate.access;

    const targetUserId = Number(params.id);
    if (!Number.isFinite(targetUserId) || targetUserId <= 0) {
      return NextResponse.json({ error: "Invalid user id" }, { status: 400 });
    }

    if (targetUserId !== access.user_id) {
      const sharedRes = await query(
        `SELECT 1
         FROM conversation_members cm_self
         JOIN conversation_members cm_target
           ON cm_target.conversation_id = cm_self.conversation_id
         WHERE cm_self.user_id = $1
           AND cm_target.user_id = $2
         LIMIT 1`,
        [access.user_id, targetUserId]
      );
      if (!sharedRes.rowCount) {
        return NextResponse.json({ error: "Profile not available" }, { status: 403 });
      }
    }

    const res = await query(
      `SELECT
         u.id,
         u.full_name,
         u.email,
         u.role,
         u.phone,
         u.work_location,
         u.department,
         u.designation,
         u.employment_type,
         u.employment_status,
         mgr.full_name AS manager_name,
         COALESCE(cup.manual_presence, 'available') AS manual_presence
       FROM users u
       LEFT JOIN users mgr ON mgr.id = u.reporting_manager_user_id
       LEFT JOIN chat_user_preferences cup ON cup.user_id = u.id
       WHERE u.id = $1
       LIMIT 1`,
      [targetUserId]
    );

    if (!res.rowCount) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    return NextResponse.json(
      { profile: res.rows[0] },
      { headers: { "Cache-Control": "private, max-age=30" } }
    );
  } catch (error) {
    console.error("chat/users/profile GET", error);
    return NextResponse.json({ error: "Failed to load profile" }, { status: 500 });
  }
}
