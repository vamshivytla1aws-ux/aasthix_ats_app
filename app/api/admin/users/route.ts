import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAuditLog } from "@/lib/auditLog";
import { query } from "@/lib/db";
import { canDelegatedAdminAssignRole, requireWorkspaceOwnerOrAdmin } from "@/lib/admin/accessAuth";
import { INVITE_ROLES } from "@/lib/rbacConstants";
import { createTemporaryPassword, TEMPORARY_PASSWORD_HOURS } from "@/lib/temporaryPasswords";

export const runtime = "nodejs";

const newUserSchema = z.object({
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().toLowerCase().email().max(254),
  role: z.enum(INVITE_ROLES),
});

export async function POST(request: Request) {
  const auth = await requireWorkspaceOwnerOrAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const input = newUserSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return NextResponse.json({ error: "Enter a name, valid work email and role." }, { status: 400 });
  }
  const { name, email, role } = input.data;
  if (!canDelegatedAdminAssignRole(auth.isOwner, role)) {
    return NextResponse.json({ error: "Only the workspace owner can create admin or owner accounts." }, { status: 403 });
  }
  if (email === process.env.WORKSPACE_OWNER_EMAIL?.trim().toLowerCase()) {
    return NextResponse.json({ error: "That email belongs to the workspace owner." }, { status: 409 });
  }
  try {
    const { password, hash } = await createTemporaryPassword();
    const { rows } = await query(
      `INSERT INTO users (full_name, email, role, password_hash, access_scope, invited_by_user_id,
                          temporary_password_expires_at, employee_code)
       SELECT $1, $2, $3, $4, 'own', $5, NOW() + $6::int * INTERVAL '1 hour',
              CASE WHEN $3 = 'employee' THEN 'EMP-' || nextval('employee_code_seq')::text END
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email) = $2)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, temporary_password_expires_at AS "expiresAt"`,
      [name, email, role, hash, auth.access.user_id, TEMPORARY_PASSWORD_HOURS]
    );
    if (!rows[0]) {
      return NextResponse.json({ error: "An account already uses that email. Find it in Workspace users to manage its sign-in." }, { status: 409 });
    }
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "admin.user_created",
      metadata: { target_user_id: rows[0].id, role },
    });
    return NextResponse.json({
      email, password, expiresAt: rows[0].expiresAt, loginPath: role === "employee" ? "/employee/login" : "/login",
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Unable to add workspace user", error);
    return NextResponse.json({ error: "Could not add the user. Try again." }, { status: 500 });
  }
}
