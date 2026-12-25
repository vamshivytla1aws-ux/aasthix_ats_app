import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/auditLog";
import { getPublicBaseUrl } from "@/lib/publicUrl";
import { getWhatsAppConfig, isWhatsAppConfigured, isWhatsAppEnabled } from "@/lib/whatsapp/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET() {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const cfg = getWhatsAppConfig();
  const baseUrl = getPublicBaseUrl().replace(/\/+$/, "");

  try {
    const [tplRes, lastHookRes, countRes] = await Promise.all([
      query(
        `SELECT id, key, meta_template_name, language_code, category, body_preview, variables_count, active, updated_at
         FROM whatsapp_templates
         ORDER BY key ASC`
      ),
      query(`SELECT received_at FROM whatsapp_webhook_events ORDER BY received_at DESC LIMIT 1`),
      query(
        `SELECT
           COUNT(*) FILTER (WHERE direction = 'outbound' AND created_at >= NOW() - INTERVAL '30 days')::int AS outbound_30d,
           COUNT(*) FILTER (WHERE direction = 'inbound' AND created_at >= NOW() - INTERVAL '30 days')::int AS inbound_30d
         FROM whatsapp_messages`
      ),
    ]);

    // Never return raw tokens or app secrets.
    return NextResponse.json(
      {
        enabled: isWhatsAppEnabled(cfg),
        flag_enabled: cfg.enabled,
        configured: isWhatsAppConfigured(cfg),
        api_version: cfg.apiVersion,
        default_country_code: cfg.defaultCountryCode,
        phone_number_id_set: Boolean(cfg.phoneNumberId),
        business_account_id_set: Boolean(cfg.businessAccountId),
        access_token_set: Boolean(cfg.accessToken),
        app_secret_set: Boolean(cfg.appSecret),
        verify_token_set: Boolean(cfg.verifyToken),
        webhook_url: `${baseUrl}/api/webhooks/whatsapp`,
        last_webhook_at: lastHookRes.rows[0]?.received_at ?? null,
        stats_30d: countRes.rows[0] ?? { outbound_30d: 0, inbound_30d: 0 },
        templates: tplRes.rows || [],
      },
      { headers: NO_STORE }
    );
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") {
      return NextResponse.json(
        {
          enabled: false,
          flag_enabled: cfg.enabled,
          configured: isWhatsAppConfigured(cfg),
          api_version: cfg.apiVersion,
          default_country_code: cfg.defaultCountryCode,
          phone_number_id_set: Boolean(cfg.phoneNumberId),
          business_account_id_set: Boolean(cfg.businessAccountId),
          access_token_set: Boolean(cfg.accessToken),
          app_secret_set: Boolean(cfg.appSecret),
          verify_token_set: Boolean(cfg.verifyToken),
          webhook_url: `${baseUrl}/api/webhooks/whatsapp`,
          last_webhook_at: null,
          stats_30d: { outbound_30d: 0, inbound_30d: 0 },
          templates: [],
          migration_required: true,
        },
        { headers: NO_STORE }
      );
    }
    console.error("GET /api/settings/whatsapp", err);
    return NextResponse.json({ error: "Failed to load WhatsApp settings" }, { status: 500, headers: NO_STORE });
  }
}

export async function PATCH(request: Request) {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const body = (await request.json().catch(() => null)) as {
    key?: unknown;
    meta_template_name?: unknown;
    language_code?: unknown;
    body_preview?: unknown;
    active?: unknown;
  } | null;

  const key = typeof body?.key === "string" ? body.key.trim() : "";
  const metaName = typeof body?.meta_template_name === "string" ? body.meta_template_name.trim() : "";
  const lang = typeof body?.language_code === "string" ? body.language_code.trim() : "en";
  const preview = typeof body?.body_preview === "string" ? body.body_preview.trim().slice(0, 1024) : "";
  const active = typeof body?.active === "boolean" ? body.active : true;

  if (!key || !/^[a-z0-9_]{1,64}$/.test(key)) {
    return NextResponse.json({ error: "Invalid template key" }, { status: 400, headers: NO_STORE });
  }
  if (!metaName || !/^[a-z0-9_]{1,128}$/.test(metaName)) {
    return NextResponse.json(
      { error: "Meta template name must contain only lowercase letters, numbers, and underscores." },
      { status: 400, headers: NO_STORE }
    );
  }
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(lang)) {
    return NextResponse.json({ error: "Invalid language code (e.g. en or en_US)." }, { status: 400, headers: NO_STORE });
  }

  try {
    const upd = await query(
      `UPDATE whatsapp_templates
       SET meta_template_name = $2,
           language_code = $3,
           body_preview = CASE WHEN $4 <> '' THEN $4 ELSE body_preview END,
           active = $5,
           updated_by_user_id = $6,
           updated_at = NOW()
       WHERE key = $1
       RETURNING id, key, meta_template_name, language_code, category, body_preview, variables_count, active, updated_at`,
      [key, metaName, lang, preview, active, auth.access.user_id]
    );
    if (!upd.rowCount) {
      return NextResponse.json({ error: "Template not found" }, { status: 404, headers: NO_STORE });
    }
    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "whatsapp.settings_updated",
      metadata: { key, meta_template_name: metaName, language_code: lang, active },
    });
    return NextResponse.json({ ok: true, template: upd.rows[0] }, { headers: NO_STORE });
  } catch (err) {
    console.error("PATCH /api/settings/whatsapp", err);
    return NextResponse.json({ error: "Failed to update template" }, { status: 500, headers: NO_STORE });
  }
}
