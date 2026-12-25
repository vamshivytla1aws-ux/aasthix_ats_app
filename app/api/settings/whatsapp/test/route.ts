import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";
import { writeAuditLog } from "@/lib/auditLog";
import { getWhatsAppConfig, isWhatsAppEnabled, normalizePhoneToE164 } from "@/lib/whatsapp/config";
import { sendWhatsAppTemplateMessage } from "@/lib/whatsapp/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const rate = checkSlidingRateLimit(`wa:test:${auth.access.user_id}`, 5, 10 * 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many test messages sent. Wait a few minutes." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec), ...NO_STORE } }
    );
  }

  const cfg = getWhatsAppConfig();
  if (!isWhatsAppEnabled(cfg)) {
    return NextResponse.json(
      { error: "WhatsApp Cloud API is not enabled. Set WHATSAPP_ENABLED=true, WHATSAPP_PHONE_NUMBER_ID, and WHATSAPP_ACCESS_TOKEN." },
      { status: 503, headers: NO_STORE }
    );
  }

  const body = (await request.json().catch(() => null)) as {
    toPhone?: unknown;
    templateName?: unknown;
    languageCode?: unknown;
  } | null;

  const toE164 = normalizePhoneToE164(
    typeof body?.toPhone === "string" ? body.toPhone : "",
    cfg.defaultCountryCode
  );
  if (!toE164) {
    return NextResponse.json(
      { error: "Enter a valid 10-digit Indian mobile number or E.164 phone number." },
      { status: 400, headers: NO_STORE }
    );
  }

  const templateName =
    typeof body?.templateName === "string" && /^[a-z0-9_]{1,128}$/.test(body.templateName.trim())
      ? body.templateName.trim()
      : "hello_world";
  const languageCode =
    typeof body?.languageCode === "string" && /^[a-z]{2}(_[A-Z]{2})?$/.test(body.languageCode.trim())
      ? body.languageCode.trim()
      : "en_US";

  const result = await sendWhatsAppTemplateMessage({
    toE164,
    templateName,
    languageCode,
    bodyParams: [],
    config: cfg,
  });

  await writeAuditLog({
    actorUserId: auth.access.user_id,
    action: "whatsapp.message_sent",
    metadata: { test: true, template_name: templateName, ok: result.ok },
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.errorMessage, code: result.errorCode },
      { status: 502, headers: NO_STORE }
    );
  }

  return NextResponse.json(
    { ok: true, messageId: result.messageId, to: toE164, templateName },
    { headers: NO_STORE }
  );
}
