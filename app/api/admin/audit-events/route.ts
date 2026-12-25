import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { toCsv } from "@/lib/hrms/csv";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("audit.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });

    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parsePositiveInt(searchParams.get("page")) || 1);
    const limit = Math.min(200, Math.max(1, parsePositiveInt(searchParams.get("limit")) || 50));
    const offset = (page - 1) * limit;
    const actionFilter = (searchParams.get("action") || "").trim();
    const actorFilter = parsePositiveInt(searchParams.get("actor_user_id"));
    const q = (searchParams.get("q") || "").trim();
    const fromDate = (searchParams.get("from") || "").trim();
    const toDate = (searchParams.get("to") || "").trim();
    const format = (searchParams.get("format") || "").toLowerCase();

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (actionFilter) {
      params.push(`%${actionFilter.replace(/[\\%_]/g, "\\$&")}%`);
      conditions.push(`e.action ILIKE $${params.length} ESCAPE '\\'`);
    }
    if (actorFilter) {
      params.push(actorFilter);
      conditions.push(`e.actor_user_id = $${params.length}`);
    }
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, "\\$&")}%`);
      const idx = params.length;
      conditions.push(
        `(e.action ILIKE $${idx} ESCAPE '\\' OR COALESCE(u.full_name, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(u.email, '') ILIKE $${idx} ESCAPE '\\' OR e.metadata::text ILIKE $${idx} ESCAPE '\\')`,
      );
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      params.push(fromDate);
      conditions.push(`e.created_at >= $${params.length}::date`);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      params.push(toDate);
      conditions.push(`e.created_at < ($${params.length}::date + INTERVAL '1 day')`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const exportLimit = format === "csv" || format === "json" ? Math.min(2000, Math.max(limit, 500)) : limit;
    const exportOffset = format === "csv" || format === "json" ? 0 : offset;

    const [countRes, rowsRes] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS total
         FROM app_audit_events e
         LEFT JOIN users u ON u.id = e.actor_user_id
         ${where}`,
        params,
      ),
      query(
        `SELECT e.id, e.actor_user_id, u.full_name AS actor_name, u.email AS actor_email, e.action, e.metadata, e.created_at
         FROM app_audit_events e
         LEFT JOIN users u ON u.id = e.actor_user_id
         ${where}
         ORDER BY e.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, exportLimit, exportOffset],
      ),
    ]);

    const total = Number(countRes.rows[0]?.total || 0);
    const events = rowsRes.rows || [];
    const truncated = (format === "csv" || format === "json") && total > events.length;

    if (format === "csv") {
      const csvRows = events.map((ev: Record<string, unknown>) => ({
        id: Number(ev.id),
        created_at: ev.created_at ? new Date(String(ev.created_at)).toISOString() : "",
        action: String(ev.action || ""),
        actor_user_id: ev.actor_user_id == null ? "" : Number(ev.actor_user_id),
        actor_name: String(ev.actor_name || ""),
        actor_email: String(ev.actor_email || ""),
        metadata: JSON.stringify(ev.metadata ?? {}),
      }));
      const csv = csvRows.length ? toCsv(csvRows) : "id,created_at,action,actor_user_id,actor_name,actor_email,metadata";
      return new NextResponse(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="audit-events.csv"',
          "Cache-Control": "private, no-store",
          "X-Export-Truncated": truncated ? "true" : "false",
        },
      });
    }

    if (format === "json") {
      return new NextResponse(JSON.stringify({ total, truncated, events }, null, 2), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="audit-events.json"',
          "Cache-Control": "private, no-store",
        },
      });
    }

    return NextResponse.json(
      { events, total, page, limit, total_pages: Math.max(1, Math.ceil(total / limit)) },
      { headers: NO_STORE_HEADERS },
    );
  } catch (e) {
    console.error("audit-events GET", e);
    return NextResponse.json({ error: "Failed to load audit events" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
