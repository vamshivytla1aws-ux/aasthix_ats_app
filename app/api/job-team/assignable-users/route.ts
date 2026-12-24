import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Safe active-user picker for assigning hiring team members on a job (no role/permission dump). */
export async function GET() {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const res = await query(
      `SELECT id, full_name, email
       FROM users
       WHERE COALESCE(is_active, true) = true
       ORDER BY LOWER(COALESCE(NULLIF(full_name, ''), email)) ASC
       LIMIT 200`,
      []
    );
    return NextResponse.json({
      users: (res.rows as Array<{ id: number | string; full_name: string | null; email: string }>).map((u) => ({
        id: Number(u.id),
        full_name: u.full_name || u.email,
        email: u.email,
      })),
    });
  } catch (e) {
    console.error("GET /api/job-team/assignable-users", e);
    return NextResponse.json({ error: "Failed to load users" }, { status: 500 });
  }
}
