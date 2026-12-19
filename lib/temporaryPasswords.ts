import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { query } from "@/lib/db";

export const TEMPORARY_PASSWORD_HOURS = 24;

export async function createTemporaryPassword() {
  const password = randomBytes(18).toString("base64url");
  return { password, hash: await bcrypt.hash(password, 12) };
}

export async function renewTemporaryPassword(userId: number, scope: "employee" | "workspace", version: number) {
  const { password, hash } = await createTemporaryPassword();
  const { rows } = await query(
    `WITH updated_user AS (UPDATE users
       SET password_hash = $2, temporary_password_expires_at = NOW() + $3::int * INTERVAL '1 hour',
           token_version = COALESCE(token_version, 1) + 1, updated_at = NOW()
     WHERE id = $1 AND COALESCE(token_version, 1) = $4 AND COALESCE(is_active, true)
       AND ($5 <> 'employee' OR role = 'employee')
       AND (role <> 'employee' OR COALESCE(employment_status, 'active') NOT IN ('inactive', 'resigned'))
       AND role NOT IN ('owner', 'workspace_owner') AND lower(email) <> $6
     RETURNING id, email, role, temporary_password_expires_at AS "expiresAt"),
     revoked_tokens AS (DELETE FROM personal_access_tokens WHERE user_id IN (SELECT id FROM updated_user))
     SELECT email, role, "expiresAt" FROM updated_user`,
    [userId, hash, TEMPORARY_PASSWORD_HOURS, version, scope, process.env.WORKSPACE_OWNER_EMAIL?.trim().toLowerCase() ?? ""]
  );
  if (!rows[0]) return null;
  const { email, role, expiresAt } = rows[0];
  return { email, password, expiresAt, loginPath: role === "employee" ? "/employee/login" : "/login" };
}
