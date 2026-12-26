import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";
import { requireAccessControlManager } from "@/lib/admin/accessAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

const createSchema = z.object({
  kind: z.enum(["department", "location", "business_unit"]),
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().max(32).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  country: z.string().trim().max(4).optional(),
  timezone: z.string().trim().max(64).optional(),
});

export async function GET() {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  try {
    const [depts, locs, bus] = await Promise.all([
      query(`SELECT d.id, d.name, d.code, d.is_active, COUNT(u.id)::int AS user_count
             FROM departments d LEFT JOIN users u ON u.department_id = d.id
             GROUP BY d.id ORDER BY d.name ASC`),
      query(`SELECT l.id, l.name, l.city, l.country, l.timezone, l.is_active, COUNT(u.id)::int AS user_count
             FROM locations l LEFT JOIN users u ON u.location_id = l.id
             GROUP BY l.id ORDER BY l.name ASC`),
      query(`SELECT b.id, b.name, b.code, b.is_active, COUNT(u.id)::int AS user_count
             FROM business_units b LEFT JOIN users u ON u.business_unit_id = b.id
             GROUP BY b.id ORDER BY b.name ASC`),
    ]);
    return NextResponse.json(
      { departments: depts.rows, locations: locs.rows, business_units: bus.rows },
      { headers: NO_STORE },
    );
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "42P01") {
      return NextResponse.json({ departments: [], locations: [], business_units: [], migration_required: true }, { headers: NO_STORE });
    }
    console.error("GET /api/admin/org error", err);
    return NextResponse.json({ error: "Failed to load org units" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const auth = await requireAccessControlManager();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE });

  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid org unit payload" }, { status: 400, headers: NO_STORE });
  }
  const { kind, name, code, city, country, timezone } = parsed.data;

  try {
    let row;
    if (kind === "department") {
      const res = await query(
        `INSERT INTO departments (name, code) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING RETURNING *`,
        [name, code || null],
      );
      if (res.rowCount === 0) return NextResponse.json({ error: "Department already exists" }, { status: 409, headers: NO_STORE });
      row = res.rows[0];
    } else if (kind === "location") {
      const res = await query(
        `INSERT INTO locations (name, city, country, timezone) VALUES ($1, $2, $3, $4) ON CONFLICT (name) DO NOTHING RETURNING *`,
        [name, city || name, (country || "IN").toUpperCase(), timezone || "Asia/Kolkata"],
      );
      if (res.rowCount === 0) return NextResponse.json({ error: "Location already exists" }, { status: 409, headers: NO_STORE });
      row = res.rows[0];
    } else {
      const res = await query(
        `INSERT INTO business_units (name, code) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING RETURNING *`,
        [name, code || null],
      );
      if (res.rowCount === 0) return NextResponse.json({ error: "Business unit already exists" }, { status: 409, headers: NO_STORE });
      row = res.rows[0];
    }

    await writeAuditLog({ actorUserId: auth.access.user_id, action: `rbac.org_${kind}_created`, metadata: { name } }).catch(() => {});
    return NextResponse.json({ ok: true, item: row }, { status: 201, headers: NO_STORE });
  } catch (err) {
    console.error("POST /api/admin/org error", err);
    return NextResponse.json({ error: "Failed to create org unit" }, { status: 500, headers: NO_STORE });
  }
}
