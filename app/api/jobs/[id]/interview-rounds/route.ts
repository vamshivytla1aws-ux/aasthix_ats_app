import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobAccessPredicate, jobEditPredicate } from "@/lib/dataScope";
import { writeAuditLog } from "@/lib/auditLog";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

type RoundRow = {
  id: number;
  job_id: number;
  round_key: string;
  round_label: string;
  round_order: number;
  is_final: boolean;
};

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("jobs.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const jobId = parsePositiveInt(params.id);
    if (!jobId) {
      return NextResponse.json({ error: "Invalid job id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const accessCheck = await query(
      `SELECT j.id FROM jobs j WHERE j.id = $1 AND ${jobAccessPredicate("j", "$2")} LIMIT 1`,
      [jobId, auth.access.user_id]
    );
    if (accessCheck.rowCount === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const result = await query(
      `
      SELECT id, job_id, round_key, round_label, round_order, is_final
      FROM job_interview_rounds
      WHERE job_id = $1
      ORDER BY round_order ASC, id ASC
      `,
      [jobId]
    );

    return NextResponse.json({ rounds: result.rows as RoundRow[] }, { headers: NO_STORE_HEADERS });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json({ rounds: [] }, { headers: NO_STORE_HEADERS });
    }
    console.error("interview-rounds GET", e);
    return NextResponse.json({ error: "Failed to load interview rounds" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

/** Replace labels/order/final flags; add new rounds; drop unused rounds not referenced by applications. */
export async function PUT(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;

    const jobId = parsePositiveInt(params.id);
    if (!jobId) {
      return NextResponse.json({ error: "Invalid job id" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const accessCheck = await query(
      `SELECT j.id FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1`,
      [jobId, auth.access.user_id]
    );
    if (accessCheck.rowCount === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const body = await request.json().catch(() => null);
    const rounds = (body?.rounds ?? []) as Array<{
      id?: number;
      round_key?: string;
      round_label: string;
      round_order: number;
      is_final: boolean;
    }>;

    if (!Array.isArray(rounds) || rounds.length === 0 || rounds.length > 20) {
      return NextResponse.json({ error: "rounds must be a non-empty array (max 20)" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const seenOrders = new Set<number>();
    for (const r of rounds) {
      if (typeof r.round_label !== "string" || !r.round_label.trim()) {
        return NextResponse.json({ error: "Each round needs a non-empty round_label" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      const ord = Number(r.round_order);
      if (!Number.isInteger(ord) || ord < 1 || ord > 50) {
        return NextResponse.json({ error: "Each round needs an integer round_order between 1 and 50" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      if (seenOrders.has(ord)) {
        return NextResponse.json({ error: `Duplicate round_order ${ord}; each round must have a unique order.` }, { status: 400, headers: NO_STORE_HEADERS });
      }
      seenOrders.add(ord);
    }

    const finals = rounds.filter((r) => r.is_final === true);
    if (finals.length > 1) {
      return NextResponse.json({ error: "Only one round may be marked final" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(`SELECT id FROM job_interview_rounds WHERE job_id = $1 FOR UPDATE`, [jobId]);
      const existingIds = new Set((existing.rows as { id: number }[]).map((x) => Number(x.id)));
      const keptIds = new Set<number>();

      for (const r of rounds) {
        const label = r.round_label.trim().slice(0, 120);
        const ord = Math.trunc(Number(r.round_order));
        const isFinal = Boolean(r.is_final);
        const rid = parsePositiveInt(r.id);

        if (rid && existingIds.has(rid)) {
          await client.query(
            `
            UPDATE job_interview_rounds
            SET round_label = $1,
                round_order = $2,
                is_final = $3
            WHERE id = $4 AND job_id = $5
            `,
            [label, ord, isFinal, rid, jobId]
          );
          keptIds.add(rid);
        } else {
          const key =
            typeof r.round_key === "string" && r.round_key.trim()
              ? r.round_key.trim().replace(/\s+/g, "_").slice(0, 64)
              : `rnd_${ord}_${Math.random().toString(36).slice(2, 10)}`;
          const ins = await client.query(
            `
            INSERT INTO job_interview_rounds (job_id, round_key, round_label, round_order, is_final, created_by_user_id)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (job_id, round_key) DO UPDATE SET
              round_label = EXCLUDED.round_label,
              round_order = EXCLUDED.round_order,
              is_final = EXCLUDED.is_final
            RETURNING id
            `,
            [jobId, key, label, ord, isFinal, user.user_id]
          );
          const newId = Number((ins.rows[0] as { id: number }).id);
          keptIds.add(newId);
        }
      }

      for (const row of existing.rows as { id: number }[]) {
        const rowId = Number(row.id);
        if (keptIds.has(rowId)) continue;
        const inUse = await client.query(
          `SELECT 1 FROM applications WHERE current_interview_round_id = $1 LIMIT 1`,
          [rowId]
        );
        if (inUse.rowCount && inUse.rowCount > 0) {
          throw new Error(
            `Cannot remove round #${rowId}: candidates are still on this round. Move them first.`
          );
        }
        await client.query(`DELETE FROM job_interview_rounds WHERE id = $1 AND job_id = $2`, [rowId, jobId]);
      }

      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "jobs.interview_rounds.updated",
      metadata: { job_id: jobId, count: rounds.length },
    }).catch(() => {});

    const result = await query(
      `
      SELECT id, job_id, round_key, round_label, round_order, is_final
      FROM job_interview_rounds
      WHERE job_id = $1
      ORDER BY round_order ASC, id ASC
      `,
      [jobId]
    );

    return NextResponse.json({ rounds: result.rows as RoundRow[] }, { headers: NO_STORE_HEADERS });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json({ error: "Interview rounds table not available" }, { status: 503, headers: NO_STORE_HEADERS });
    }
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("Cannot remove round")) {
      return NextResponse.json({ error: msg }, { status: 400, headers: NO_STORE_HEADERS });
    }
    console.error("interview-rounds PUT", e);
    return NextResponse.json({ error: "Failed to save interview rounds" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
