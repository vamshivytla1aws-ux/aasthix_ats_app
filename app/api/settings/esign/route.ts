import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { buildPublicUrl } from "@/lib/publicUrl";
import { getEsignRuntimeStatus } from "@/lib/offers/esign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

/** Masked runtime status for E-Signature providers (never leaks tokens or secrets). */
export async function GET() {
  const auth = await requirePermission("settings.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const status = getEsignRuntimeStatus();
  return NextResponse.json(
    {
      ...status,
      webhooks: {
        zoho_sign: buildPublicUrl("/api/webhooks/esign/zoho_sign"),
        docusign: buildPublicUrl("/api/webhooks/esign/docusign"),
      },
    },
    { headers: NO_STORE }
  );
}
