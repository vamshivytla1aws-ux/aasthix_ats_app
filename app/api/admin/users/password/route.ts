import { NextResponse } from "next/server";
import { writeAuditLog } from "@/lib/auditLog";
import { query } from "@/lib/db";
import { normalizeRole } from "@/lib/rbac";
import { isWorkspaceOwnerRow, requireWorkspaceOwnerOrAdmin } from "@/lib/admin/accessAuth";
import { renewTemporaryPassword } from "@/lib/temporaryPasswords";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await requireWorkspaceOwnerOrAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = await request.json().catch(() => null);
  const userId = Number(body?.user_id);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    return NextResponse.json({ error: "Select a valid user." }, { status: 400 });
  }

  try {
    const { rows } = await query(
      "SELECT email, role, COALESCE(token_version, 1) AS token_version FROM users WHERE id = $1",
      [userId]
    );
    if (!rows[0]) return NextResponse.json({ error: "User not found." }, { status: 404 });
    const target = rows[0] as { email: string | null; role: string | null; token_version: number };
    if (!auth.isOwner && (isWorkspaceOwnerRow(target) || normalizeRole(target.role) === "admin")) {
      return NextResponse.json(
        { error: "Only the workspace owner can reset passwords for admin or owner accounts." },
        { status: 403 }
      );
    }
    const credential = await renewTemporaryPassword(userId, "workspace", target.token_version);
    if (!credential) {
      return NextResponse.json({ error: "This account is inactive, is the workspace owner, or changed recently. Refresh and check its status." }, { status: 409 });
    }
    await writeAuditLog({ actorUserId: auth.access.user_id, action: "admin.password_reset", metadata: { target_user_id: userId } });
    return NextResponse.json(credential, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Unable to issue temporary password", error);
    return NextResponse.json({ error: "Could not generate a temporary password. Try again." }, { status: 500 });
  }
}
