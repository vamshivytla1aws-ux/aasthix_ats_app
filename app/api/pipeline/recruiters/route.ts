import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { activeUserPredicateSql } from "@/lib/applicationVisibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Active users eligible as pipeline owner / assigned recruiter (for dropdowns). */
export async function GET() {
  try {
    const auth = await requirePermission("pipeline.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    try {
      const res = await query(
        `
        SELECT id, full_name, email
        FROM users
        WHERE ${activeUserPredicateSql()}
        ORDER BY full_name ASC NULLS LAST, id ASC
        `
      );
      return NextResponse.json(
        (res.rows as Array<{ id: number | string; full_name: string | null; email: string }>).map((r) => ({
          ...r,
          id: Number(r.id),
        }))
      );
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code !== "42703") throw error;
      const fallback = await query(
        `SELECT id, full_name, email FROM users ORDER BY full_name ASC NULLS LAST, id ASC`
      );
      return NextResponse.json(
        (fallback.rows as Array<{ id: number | string; full_name: string | null; email: string }>).map((r) => ({
          ...r,
          id: Number(r.id),
        }))
      );
    }
  } catch (e) {
    console.error("GET /api/pipeline/recruiters", e);
    return NextResponse.json({ error: "Failed to load recruiters" }, { status: 500 });
  }
}
