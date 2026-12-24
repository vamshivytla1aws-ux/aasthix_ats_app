import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requirePermission("jobs.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const res = await query(
      `SELECT id, title, department, employment_type, experience_requirement, description, created_by_user_id, created_at
       FROM jd_templates
       ORDER BY LOWER(title) ASC`,
      []
    );
    return NextResponse.json({ templates: res.rows || [] });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") return NextResponse.json({ templates: [] });
    console.error("GET /api/jobs/templates", err);
    return NextResponse.json({ error: "Failed to load templates." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("jobs.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 160) : "";
    const description = typeof body.description === "string" ? body.description.trim().slice(0, 40_000) : "";
    const department = typeof body.department === "string" ? body.department.trim().slice(0, 120) || null : null;
    const employmentType = typeof body.employment_type === "string" && body.employment_type.trim()
      ? body.employment_type.trim().slice(0, 80)
      : "Full Time";
    const experienceReq = typeof body.experience_requirement === "string"
      ? body.experience_requirement.trim().slice(0, 120) || null
      : null;

    if (!title || !description) {
      return NextResponse.json({ error: "Template title and JD description are required." }, { status: 400 });
    }
    const ins = await query(
      `INSERT INTO jd_templates (title, department, employment_type, experience_requirement, description, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [title, department, employmentType, experienceReq, description, auth.access.user_id]
    );
    return NextResponse.json({ template: ins.rows[0] }, { status: 201 });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") {
      return NextResponse.json({ error: "Templates table not initialized." }, { status: 500 });
    }
    console.error("POST /api/jobs/templates", err);
    return NextResponse.json({ error: "Failed to save template." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requirePermission("jobs.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const id = parsePositiveInt(new URL(request.url).searchParams.get("id"));
    if (!id) return NextResponse.json({ error: "Invalid template id" }, { status: 400 });

    const roleLower = (auth.access.role || "").toLowerCase();
    const isAdminOrOwner = roleLower === "admin" || roleLower === "workspace_owner" || roleLower === "owner";

    const del = isAdminOrOwner
      ? await query(`DELETE FROM jd_templates WHERE id = $1 RETURNING id`, [id])
      : await query(
          `DELETE FROM jd_templates WHERE id = $1 AND created_by_user_id = $2 RETURNING id`,
          [id, auth.access.user_id]
        );
    if (!del.rowCount) {
      return NextResponse.json({ error: "Template not found or access denied" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /api/jobs/templates", err);
    return NextResponse.json({ error: "Failed to delete template." }, { status: 500 });
  }
}
