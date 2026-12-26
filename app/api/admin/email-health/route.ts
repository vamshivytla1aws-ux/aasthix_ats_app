import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireWorkspaceOwner } from "@/lib/rbac";
import { requireWorkspaceOwnerOrAdmin } from "@/lib/admin/accessAuth";
import { sendTransactionalEmail } from "@/lib/sendTransactionalEmail";
import { writeAuditLog } from "@/lib/auditLog";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function senderDomain(value: string) {
  return value.match(/@([^>\s]+)>?$/)?.[1]?.toLowerCase() || null;
}

function configuration() {
  const sender = String(process.env.RESEND_FROM_EMAIL || "");
  const domain = senderDomain(sender);
  const verifiedDomain = process.env.RESEND_VERIFIED_DOMAIN?.trim().toLowerCase() || null;
  return {
    provider_order: String(process.env.EMAIL_PROVIDER_ORDER || "resend,smtp")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    resend_configured: Boolean(process.env.RESEND_API_KEY && sender),
    smtp_configured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
    sender: domain ? `***@${domain}` : null,
    sender_domain: domain,
    expected_verified_domain: verifiedDomain,
    sender_domain_valid: !verifiedDomain || domain === verifiedDomain,
  };
}

export async function GET() {
  const auth = await requireWorkspaceOwnerOrAdmin();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
  const events = await query(
    `SELECT provider, status, error_category, message_id, created_at
     FROM email_delivery_events ORDER BY created_at DESC LIMIT 20`,
  ).catch(() => ({ rows: [] }));
  return NextResponse.json({ configuration: configuration(), recent_events: events.rows }, { headers: NO_STORE_HEADERS });
}

export async function POST() {
  const auth = await requireWorkspaceOwner();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

  const rl = checkSlidingRateLimit(`email-health:test:${auth.access.user_id}`, 5, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many test emails sent. Please wait a minute." },
      { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const result = await sendTransactionalEmail({
    to: [auth.access.email],
    subject: "AASTHIX email delivery test",
    text: "Your AASTHIX transactional email configuration is working.",
    html: "<p>Your <strong>AASTHIX</strong> transactional email configuration is working.</p>",
  });
  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "admin.email_health.test_sent",
    metadata: { sent: result.sent, provider: result.sent ? result.provider : null },
  }).catch(() => {});

  return NextResponse.json(
    {
      ok: result.sent,
      provider: result.sent ? result.provider : null,
      configuration: configuration(),
      ...(result.sent ? {} : { error: "Test email failed. Check server email provider logs and sender verification." }),
    },
    { status: result.sent ? 200 : 502, headers: NO_STORE_HEADERS },
  );
}
