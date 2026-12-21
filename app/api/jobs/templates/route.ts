import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requirePermission("jobs.view");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const res = await query(
      `SELECT id, title, department, employment_type, experience_requirement, description, created_at
       FROM jd_templates
       ORDER BY LOWER(title) ASC`,
      [],
    );
    return NextResponse.json({ templates: res.rows || [] });
  } catch (err: any) {
    if (err?.code === "42P01") return NextResponse.json({ templates: [] });
    console.error("GET /api/jobs/templates", err);
    return NextResponse.json({ error: "Failed to load templates." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission("jobs.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = (await request.json().catch(() => null)) as {
    title?: string;
    department?: string;
    employment_type?: string;
    experience_requirement?: string;
    description?: string;
  } | null;
  const title = String(body?.title || "").trim().slice(0, 160);
  const description = String(body?.description || "").trim();
  if (!title || !description) {
    return NextResponse.json({ error: "Template title and JD description are required." }, { status: 400 });
  }
  const ins = await query(
    `INSERT INTO jd_templates (title, department, employment_type, experience_requirement, description, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      title,
      body?.department?.trim() || null,
      body?.employment_type?.trim() || "Full Time",
      body?.experience_requirement?.trim() || null,
      description,
      auth.access.user_id,
    ],
  );
  return NextResponse.json({ template: ins.rows[0] }, { status: 201 });
}

export async function DELETE(request: Request) {
  const auth = await requirePermission("jobs.manage");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const id = Number(new URL(request.url).searchParams.get("id") || 0);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid template id" }, { status: 400 });
  await query(`DELETE FROM jd_templates WHERE id = $1`, [id]);
  return NextResponse.json({ ok: true });
}
