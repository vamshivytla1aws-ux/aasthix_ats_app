import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobEditPredicate } from "@/lib/dataScope";
import {
  jobStatusRequiresDispositionReason,
  recordDispositionEvent,
  validateDispositionReason,
} from "@/lib/dispositionAudit";
import { validateStatusTransition } from "@/lib/jobStatusTransitions";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import { parseJobStatusStrict, parseOpenPositionsStrict } from "@/lib/jobs/validation";

type BatchItem = {
  id: unknown;
  status?: unknown;
  open_positions?: unknown;
  disposition_reason_id?: unknown;
};

type BatchResult = {
  id: number;
  ok: boolean;
  updated?: Record<string, unknown>;
  error?: string;
};

export async function POST(request: Request) {
  const client = await pool.connect();
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await request.json().catch(() => null);
    const items: BatchItem[] =
      body && typeof body === "object" && Array.isArray((body as { jobs?: unknown }).jobs)
        ? ((body as { jobs: BatchItem[] }).jobs)
        : [];

    if (items.length === 0) {
      return NextResponse.json({ error: "jobs array is required and must not be empty" }, { status: 400 });
    }
    if (items.length > 200) {
      return NextResponse.json({ error: "Maximum 200 jobs per batch" }, { status: 400 });
    }

    const results: BatchResult[] = [];
    const updatedIds: number[] = [];

    for (const item of items) {
      const id = parsePositiveInt(item?.id);
      if (!id) {
        results.push({ id: Number(item?.id) || 0, ok: false, error: "Invalid job id" });
        continue;
      }

      let newStatus: string | null = null;
      if (item.status !== undefined && item.status !== null && item.status !== "") {
        const sp = parseJobStatusStrict(item.status);
        if (!sp.ok) {
          results.push({ id, ok: false, error: sp.error });
          continue;
        }
        newStatus = sp.value;
      }

      let parsedPositions: number | null = null;
      if (item.open_positions !== undefined && item.open_positions !== null) {
        const pp = parseOpenPositionsStrict(item.open_positions);
        if (!pp.ok) {
          results.push({ id, ok: false, error: pp.error });
          continue;
        }
        parsedPositions = pp.value;
      }

      if (newStatus === null && parsedPositions === null) {
        results.push({ id, ok: false, error: "No valid fields to update" });
        continue;
      }

      try {
        await client.query("BEGIN");
        const prevRes = await client.query(
          `SELECT status FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1 FOR UPDATE`,
          [id, user.user_id]
        );
        if (!prevRes.rowCount) {
          await client.query("ROLLBACK");
          results.push({ id, ok: false, error: "Job not found or access denied" });
          continue;
        }
        const prevStatus = String((prevRes.rows[0] as { status: string }).status || "");
        const statusChanging = newStatus !== null && newStatus.toLowerCase() !== prevStatus.toLowerCase();

        if (statusChanging && newStatus !== null) {
          const tv = validateStatusTransition(prevStatus, newStatus);
          if (!tv.ok) {
            await client.query("ROLLBACK");
            results.push({ id, ok: false, error: tv.message });
            continue;
          }
        }

        const needsDisposition =
          statusChanging && newStatus !== null && jobStatusRequiresDispositionReason(newStatus);
        let validatedReasonId: number | null = null;
        if (needsDisposition) {
          const rid = parsePositiveInt(item.disposition_reason_id);
          if (!rid) {
            await client.query("ROLLBACK");
            results.push({
              id,
              ok: false,
              error: "disposition_reason_id is required when setting job status to Closed, Filled, or On Hold",
            });
            continue;
          }
          const v = await validateDispositionReason(rid, ["job_close"]);
          if (!v.ok) {
            await client.query("ROLLBACK");
            results.push({ id, ok: false, error: v.error ?? "Invalid disposition reason" });
            continue;
          }
          validatedReasonId = rid;
        }

        const sets: string[] = [];
        const vals: unknown[] = [];
        if (newStatus !== null) {
          vals.push(newStatus);
          sets.push(`status = $${vals.length}`);
        }
        if (parsedPositions !== null) {
          vals.push(parsedPositions);
          sets.push(`open_positions = $${vals.length}`);
        }

        const idIdx = vals.length + 1;
        const userIdx = vals.length + 2;
        vals.push(id, user.user_id);

        const result = await client.query(
          `UPDATE jobs
           SET ${sets.join(", ")}, updated_at = NOW()
           WHERE id = $${idIdx} AND ${jobEditPredicate("jobs", `$${userIdx}`)}
           RETURNING id, title, company, location, status, open_positions, employment_type, experience_requirement, description, created_at, updated_at, vendor_id`,
          vals
        );

        if (result.rows.length === 0) {
          await client.query("ROLLBACK");
          results.push({ id, ok: false, error: "Job not found or access denied" });
          continue;
        }

        const row = result.rows[0] as Record<string, unknown>;
        await client.query("COMMIT");

        if (needsDisposition && validatedReasonId !== null) {
          try {
            await recordDispositionEvent({
              userId: user.user_id,
              entityType: "job",
              entityId: id,
              reasonId: validatedReasonId,
              metadata: { previous_status: prevStatus, new_status: row.status, source: "job_batch" },
            });
          } catch (e: unknown) {
            if ((e as { code?: string })?.code !== "42P01") throw e;
          }
        }

        updatedIds.push(id);
        results.push({ id, ok: true, updated: row });
      } catch (rowErr) {
        await client.query("ROLLBACK").catch(() => undefined);
        console.error("Error batch updating job row", id, rowErr);
        results.push({ id, ok: false, error: "Failed to update job" });
      }
    }

    if (updatedIds.length > 0) {
      await writeAuditLog({
        actorUserId: user.user_id,
        action: "job.status_changed",
        metadata: { source: "job_batch", updated_ids: updatedIds, updated_count: updatedIds.length },
      });
    }

    return NextResponse.json({ results });
  } catch (error) {
    console.error("Error batch updating jobs", error);
    return NextResponse.json({ error: "Failed to batch update jobs" }, { status: 500 });
  } finally {
    client.release();
  }
}
