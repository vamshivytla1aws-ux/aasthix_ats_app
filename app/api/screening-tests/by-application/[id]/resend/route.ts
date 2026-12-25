import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { createAndSendScreeningTest } from "@/lib/screeningWorkflow";
import { query } from "@/lib/db";
import { applicationEditPredicate, hasJobTeamTable } from "@/lib/applicationVisibility";
import { parsePositiveInt } from "@/lib/security";
import { getPublicBaseUrl } from "@/lib/publicUrl";
import { checkSlidingRateLimit } from "@/lib/chat/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;

    const rl = checkSlidingRateLimit(`screening:resend:user:${user.user_id}`, 10, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many resend requests. Please wait a minute." },
        { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } },
      );
    }

    const applicationId = parsePositiveInt(params.id);
    if (!applicationId) {
      return NextResponse.json({ error: "Invalid application id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const hasTeam = await hasJobTeamTable();
    const own = await query(
      `
      SELECT a.id
      FROM applications a
      WHERE a.id = $1
        AND ${applicationEditPredicate("a", "$2", hasTeam)}
      LIMIT 1
      `,
      [applicationId, user.user_id],
    );
    if (own.rowCount === 0) {
      return NextResponse.json({ error: "Application not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const created = await createAndSendScreeningTest({
      applicationId,
      userId: Number(user.user_id),
      origin: getPublicBaseUrl(),
      reason: "manual_resend",
      sendEmail: true,
    });

    return NextResponse.json({ ok: true, ...created }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Error resending screening test by application", error);
    return NextResponse.json({ error: "Failed to resend screening test" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
