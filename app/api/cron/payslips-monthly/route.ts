import crypto from "crypto";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { queuePayrollItem } from "@/lib/salary/payrollQueue";
import { runWithCronHeartbeat } from "@/lib/cronHealth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization") || "";
  const expected = Buffer.from(`Bearer ${secret || ""}`);
  const actual = Buffer.from(authHeader);
  if (!secret || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!Number.isSafeInteger(body?.batchId) || body.batchId <= 0)
    return NextResponse.json(
      {
        error:
          "Schedule a reviewed payroll batch by batchId. Unreviewed monthly generation is disabled.",
      },
      { status: 400 },
    );
  try {
    const out = await runWithCronHeartbeat("payslips-monthly", async () => {
      const items = (
        await query(
          "SELECT id,attempts FROM hrms_payroll_batch_items WHERE batch_id=$1 AND status='queued'",
          [body.batchId],
        )
      ).rows;
      for (const item of items)
        await queuePayrollItem(Number(item.id), Number(item.attempts));
      return { queued: items.length, batchId: body.batchId };
    });
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Queue unavailable." },
      { status: 503 },
    );
  }
}
