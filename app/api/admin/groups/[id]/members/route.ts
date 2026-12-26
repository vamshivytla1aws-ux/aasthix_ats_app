import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { parsePositiveInt } from "@/lib/security";
import { requireAccessControlManager } from "@/lib/admin/accessAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: { id: string } }) {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const groupId = parsePositiveInt(context.params.id);
  if (!groupId) return NextResponse.json({ error: "Invalid group id" }, { status: 400, headers: NO_STORE });

  try {
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();

    const membersRes = await query(
      `SELECT u.id, u.full_name, u.email, u.role, COALESCE(u.is_active, TRUE) AS is_active, gm.added_at
       FROM user_group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = $1
       ORDER BY u.full_name ASC NULLS LAST, u.email ASC
       LIMIT 200`,
      [groupId]
    );

    const candidateParams: unknown[] = [groupId];
    let candidateWhere = `WHERE u.email <> 'recruitment-bot@aasthix.invalid'
      AND COALESCE(u.is_active, TRUE) = TRUE
      AND NOT EXISTS (
        SELECT 1 FROM user_group_members gm WHERE gm.group_id = $1 AND gm.user_id = u.id
      )`;
    if (q) {
      candidateParams.push(`%${q}%`);
      candidateWhere += ` AND (LOWER(COALESCE(u.full_name, '')) LIKE $2 OR LOWER(COALESCE(u.email, '')) LIKE $2)`;
    }

    const availableRes = await query(
      `SELECT u.id, u.full_name, u.email, u.role
       FROM users u
       ${candidateWhere}
       ORDER BY u.full_name ASC NULLS LAST, u.email ASC
       LIMIT 50`,
      candidateParams
    );

    return NextResponse.json(
      {
        group_id: groupId,
        members: membersRes.rows,
        available_users: availableRes.rows,
      },
      { headers: NO_STORE }
    );
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") {
      return NextResponse.json({ group_id: groupId, members: [], available_users: [], migration_required: true }, { headers: NO_STORE });
    }
    console.error("GET /api/admin/groups/[id]/members error", err);
    return NextResponse.json({ error: "Failed to load group members" }, { status: 500, headers: NO_STORE });
  }
}
