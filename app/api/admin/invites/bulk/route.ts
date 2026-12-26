import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { generateInviteToken, hashInviteToken } from "@/lib/inviteToken";
import { writeAuditLog } from "@/lib/auditLog";
import { INVITE_ROLES } from "@/lib/rbacConstants";
import { buildPublicUrl } from "@/lib/publicUrl";
import { requireAccessControlManager } from "@/lib/admin/accessAuth";
import { sendInviteEmail } from "@/lib/admin/inviteEmail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };
const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

const entrySchema = z.object({
  email: z.string().trim().email().max(200),
  role: z.string().trim().optional(),
  access_scope: z.enum(["own", "team", "all"]).optional(),
});

const bulkInviteSchema = z.object({
  entries: z.array(entrySchema).min(1).max(100),
  default_role: z.string().trim().default("employee"),
  default_scope: z.enum(["own", "team", "all"]).default("own"),
  send_emails: z.boolean().default(true),
});

export async function POST(request: Request) {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const parsed = bulkInviteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Provide between 1 and 100 valid email entries." }, { status: 400, headers: NO_STORE });
  }
  const { entries, default_role, default_scope, send_emails } = parsed.data;
  const results: Array<{ email: string; status: "created" | "skipped" | "failed"; reason?: string; inviteUrl?: string; email_sent?: boolean }> = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    const emailNorm = entry.email.trim().toLowerCase();
    if (seen.has(emailNorm)) {
      results.push({ email: emailNorm, status: "skipped", reason: "duplicate in batch" });
      continue;
    }
    seen.add(emailNorm);

    const role = (entry.role || default_role || "employee").trim().toLowerCase();
    const scope = (entry.access_scope || default_scope || "own").trim().toLowerCase();
    if (!(INVITE_ROLES as readonly string[]).includes(role)) {
      results.push({ email: emailNorm, status: "failed", reason: `invalid role: ${role}` });
      continue;
    }

    try {
      const exists = await query(`SELECT 1 FROM users WHERE lower(email) = lower($1) LIMIT 1`, [emailNorm]);
      if (exists.rowCount && exists.rowCount > 0) {
        results.push({ email: emailNorm, status: "skipped", reason: "user already exists" });
        continue;
      }

      const raw = generateInviteToken();
      const tokenHash = hashInviteToken(raw);
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

      await query(`DELETE FROM user_invites WHERE lower(email) = lower($1) AND accepted_at IS NULL`, [emailNorm]);
      await query(
        `INSERT INTO user_invites (email, token_hash, role, access_scope, expires_at, created_by_user_id, permission_overrides, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, NOW())`,
        [emailNorm, tokenHash, role, scope, expiresAt, auth.access.user_id],
      );

      const inviteUrl = buildPublicUrl(`/invite/accept?token=${encodeURIComponent(raw)}`);
      let emailSent = false;
      if (send_emails) {
        const delivery = await sendInviteEmail(emailNorm, role, scope, inviteUrl, expiresAt).catch(() => ({ sent: false as const }));
        emailSent = delivery.sent;
        await query(
          `UPDATE user_invites SET sent_at = CASE WHEN $2 THEN NOW() ELSE sent_at END, updated_at = NOW() WHERE token_hash = $1`,
          [tokenHash, emailSent],
        );
      }

      results.push({ email: emailNorm, status: "created", inviteUrl, email_sent: emailSent });
    } catch {
      results.push({ email: emailNorm, status: "failed", reason: "database error" });
    }
  }

  const createdCount = results.filter((r) => r.status === "created").length;
  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "auth.invite.bulk_created",
    metadata: { requested: entries.length, created: createdCount },
  }).catch(() => {});

  return NextResponse.json({ ok: true, created_count: createdCount, results }, { status: 201, headers: NO_STORE });
}
