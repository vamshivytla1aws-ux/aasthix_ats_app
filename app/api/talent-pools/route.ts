import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requirePermission("candidates.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const res = await query(
      `SELECT p.id, p.name, p.description, p.created_at,
              COUNT(m.candidate_id)::int AS member_count,
              COALESCE(ARRAY_AGG(m.candidate_id) FILTER (WHERE m.candidate_id IS NOT NULL), '{}') AS member_ids
       FROM talent_pools p
       LEFT JOIN talent_pool_members m ON m.pool_id = p.id
       GROUP BY p.id
       ORDER BY LOWER(p.name) ASC`,
      [],
    );
    return NextResponse.json({ pools: res.rows || [] });
  } catch (err: any) {
    if (err?.code === "42P01") return NextResponse.json({ pools: [] });
    console.error("GET /api/talent-pools", err);
    return NextResponse.json({ error: "Failed to load talent pools." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("candidates.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = (await request.json().catch(() => null)) as {
    mode?: "create" | "add_members";
    name?: string;
    description?: string;
    pool_id?: number;
    candidate_ids?: number[];
  } | null;

  if (body?.mode === "add_members") {
    const poolId = Number(body.pool_id || 0);
    const ids = Array.isArray(body.candidate_ids)
      ? body.candidate_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    if (!Number.isInteger(poolId) || poolId <= 0 || ids.length === 0) {
      return NextResponse.json({ error: "pool_id and candidate_ids are required." }, { status: 400 });
    }
    for (const cid of ids) {
      await query(
        `INSERT INTO talent_pool_members (pool_id, candidate_id, added_by_user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (pool_id, candidate_id) DO NOTHING`,
        [poolId, cid, auth.access.user_id],
      );
    }
    return NextResponse.json({ ok: true, added: ids.length });
  }

  const name = String(body?.name || "").trim().slice(0, 120);
  if (!name) return NextResponse.json({ error: "Pool name is required." }, { status: 400 });
  const ins = await query(
    `INSERT INTO talent_pools (name, description, created_by_user_id)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [name, body?.description?.trim() || null, auth.access.user_id],
  );
  return NextResponse.json({ pool: ins.rows[0] }, { status: 201 });
}

export async function DELETE(request: Request) {
  const auth = await requirePermission("candidates.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const id = Number(new URL(request.url).searchParams.get("id") || 0);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid pool id" }, { status: 400 });
  await query(`DELETE FROM talent_pools WHERE id = $1`, [id]);
  return NextResponse.json({ ok: true });
}
