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

    const testId = parsePositiveInt(params.id);
    if (!testId) {
      return NextResponse.json({ error: "Invalid test id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const hasTeam = await hasJobTeamTable();
    const currentRes = await query(
      `
      SELECT st.application_id
      FROM screening_tests st
      JOIN applications a ON a.id = st.application_id
      WHERE st.id = $1
        AND ${applicationEditPredicate("a", "$2", hasTeam)}
      LIMIT 1
      `,
      [testId, user.user_id],
    );
    if (currentRes.rowCount === 0) {
      return NextResponse.json({ error: "Screening test not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const applicationId = Number(currentRes.rows[0].application_id);
    const created = await createAndSendScreeningTest({
      applicationId,
      userId: Number(user.user_id),
      origin: getPublicBaseUrl(),
      reason: "manual_resend",
      sendEmail: true,
    });

    return NextResponse.json({ ok: true, ...created }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Error resending screening test", error);
    return NextResponse.json({ error: "Failed to resend screening test" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
