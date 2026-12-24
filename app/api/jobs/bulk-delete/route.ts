import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { cancelGoogleMeetEventsForJobs } from "@/lib/jobs/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IDS = 200;

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const raw = (body as { ids?: unknown }).ids;
    if (!Array.isArray(raw)) {
      return NextResponse.json({ error: "Provide a non-empty ids array" }, { status: 400 });
    }

    const ids = Array.from(
      new Set(raw.map((x) => parsePositiveInt(x)).filter((n): n is number => n !== null))
    );
    if (ids.length === 0) {
      return NextResponse.json({ error: "Provide a non-empty ids array" }, { status: 400 });
    }
    if (ids.length > MAX_IDS) {
      return NextResponse.json({ error: `Maximum ${MAX_IDS} jobs per bulk delete.` }, { status: 400 });
    }

    const allowedRes = await query(
      `SELECT id FROM jobs WHERE id = ANY($1::bigint[]) AND ${jobEditPredicate("jobs", "$2")}`,
      [ids, auth.access.user_id]
    );
    const allowedIds = (allowedRes.rows as Array<{ id: string | number }>).map((r) => Number(r.id));

    const meetCancel = allowedIds.length > 0
      ? await cancelGoogleMeetEventsForJobs(allowedIds)
      : { cancelled: 0, failed: 0 };

    const result = allowedIds.length > 0
      ? await query(
          `DELETE FROM jobs WHERE id = ANY($1::bigint[]) AND ${jobEditPredicate("jobs", "$2")} RETURNING id`,
          [allowedIds, auth.access.user_id]
        )
      : { rows: [] as Array<{ id: string | number }> };

    const deletedIds = (result.rows as Array<{ id: string | number }>).map((r) => Number(r.id));

    if (deletedIds.length > 0) {
      await writeAuditLog({
        actorUserId: auth.access.user_id,
        action: "job.bulk_deleted",
        metadata: {
          deleted_ids: deletedIds,
          deleted_count: deletedIds.length,
          requested_count: ids.length,
          meet_cancelled: meetCancel.cancelled,
          meet_cancel_failed: meetCancel.failed,
        },
      });
    }

    return NextResponse.json({
      success: true,
      deleted_count: deletedIds.length,
      deleted_ids: deletedIds,
      requested_count: ids.length,
      meet_cancelled: meetCancel.cancelled,
    });
  } catch (error) {
    console.error("bulk-delete jobs", error);
    return NextResponse.json({ error: "Failed to delete jobs" }, { status: 500 });
  }
}
