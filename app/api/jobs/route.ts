import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobEditPredicate } from "@/lib/dataScope";
import { writeAuditLog } from "@/lib/auditLog";
import { jobStatusRequiresDispositionReason } from "@/lib/dispositionRules";
import { parsePositiveInt } from "@/lib/security";
import {
  parseJobStatusStrict,
  parseOpenPositionsStrict,
  validateAccessibleVendorId,
} from "@/lib/jobs/validation";

export const dynamic = "force-dynamic";

function isManageRole(access: { role: string; permissions: Record<string, boolean> }) {
  const roleLower = (access.role || "").toLowerCase();
  return (
    roleLower === "admin" ||
    roleLower === "workspace_owner" ||
    roleLower === "owner" ||
    access.permissions["jobs.manage"] === true
  );
}

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("jobs.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const url = new URL(request.url);
    const qRaw = (url.searchParams.get("q") || "").trim();
    const statusRaw = (url.searchParams.get("status") || "").trim();
    const vendorRaw = (url.searchParams.get("vendor_id") || "").trim();
    const employmentRaw = (url.searchParams.get("employment_type") || "").trim();
    const ownerRaw = (url.searchParams.get("owner_id") || "").trim();
    const mine = url.searchParams.get("mine") === "1" || url.searchParams.get("mine") === "true";
    const sortRaw = (url.searchParams.get("sort") || "recent").trim().toLowerCase();

    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");
    const usePagination = limitParam !== null || offsetParam !== null;
    const limitNum = Number(limitParam);
    const offsetNum = Number(offsetParam);
    const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(200, Math.trunc(limitNum)) : 50;
    const offset = Number.isFinite(offsetNum) && offsetNum >= 0 ? Math.trunc(offsetNum) : 0;

    const canManage = isManageRole(auth.access);
    const vals: unknown[] = [auth.access.user_id];
    const where: string[] = ["$1::bigint IS NOT NULL"];

    if (qRaw) {
      vals.push(`%${qRaw.toLowerCase()}%`);
      const p = `$${vals.length}`;
      where.push(`(
        LOWER(COALESCE(j.title, '')) LIKE ${p}
        OR LOWER(COALESCE(j.company, '')) LIKE ${p}
        OR LOWER(COALESCE(j.location, '')) LIKE ${p}
        OR LOWER(COALESCE(j.description, '')) LIKE ${p}
        OR LOWER(COALESCE(v.name, '')) LIKE ${p}
      )`);
    }
    if (statusRaw) {
      vals.push(statusRaw.toLowerCase());
      where.push(`LOWER(COALESCE(j.status, 'Open')) = $${vals.length}`);
    }
    if (vendorRaw) {
      const vid = parsePositiveInt(vendorRaw);
      if (vid) {
        vals.push(vid);
        where.push(`j.vendor_id = $${vals.length}`);
      }
    }
    if (employmentRaw) {
      vals.push(employmentRaw.toLowerCase());
      where.push(`LOWER(COALESCE(j.employment_type, 'Full Time')) = $${vals.length}`);
    }
    if (mine) {
      where.push(`(
        j.created_by_user_id = $1::bigint
        OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1::bigint)
      )`);
    } else if (ownerRaw) {
      const oid = parsePositiveInt(ownerRaw);
      if (oid) {
        vals.push(oid);
        where.push(`j.created_by_user_id = $${vals.length}`);
      }
    }

    const whereSql = `WHERE ${where.join(" AND ")}`;
    const orderBy =
      sortRaw === "title"
        ? "LOWER(COALESCE(j.title, '')) ASC, j.id DESC"
        : sortRaw === "openings"
          ? "COALESCE(j.open_positions, 0) DESC, j.id DESC"
          : sortRaw === "applicants"
            ? "COALESCE(stats.total, 0) DESC, j.id DESC"
            : sortRaw === "oldest"
              ? "j.created_at ASC NULLS LAST, j.id ASC"
              : "j.created_at DESC NULLS LAST, j.id DESC";

    const canEditExpr = canManage ? jobEditPredicate("j", "$1") : "FALSE";

    let totalCount: number | null = null;
    if (usePagination) {
      const countRes = await query(
        `SELECT COUNT(*)::int AS cnt
         FROM jobs j
         LEFT JOIN vendors v ON v.id = j.vendor_id
         ${whereSql}`,
        vals
      );
      totalCount = Number((countRes.rows[0] as { cnt?: number })?.cnt ?? 0);
    }

    const pageClause = usePagination ? `LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}` : "";
    const queryVals = usePagination ? [...vals, limit, offset] : vals;

    const result = await query(
      `
      SELECT
        j.id,
        j.title,
        j.company,
        j.location,
        j.status,
        j.open_positions,
        j.employment_type,
        j.experience_requirement,
        j.description,
        j.created_at,
        j.updated_at,
        j.created_by_user_id,
        j.vendor_id,
        v.name AS vendor_name,
        owner_u.full_name AS owner_name,
        ${canEditExpr} AS can_edit,
        COALESCE(stats.total, 0)::int AS application_count,
        COALESCE(stats.applied, 0)::int AS applied_count,
        COALESCE(stats.screening, 0)::int AS screening_count,
        COALESCE(stats.screening_failed, 0)::int AS screening_failed_count,
        COALESCE(stats.interview, 0)::int AS interview_count,
        COALESCE(stats.selected, 0)::int AS selected_count,
        COALESCE(stats.rejected, 0)::int AS rejected_count
      FROM jobs j
      LEFT JOIN vendors v ON v.id = j.vendor_id
      LEFT JOIN users owner_u ON owner_u.id = j.created_by_user_id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE a.stage = 'Applied')::int AS applied,
          COUNT(*) FILTER (WHERE a.stage = 'Screening')::int AS screening,
          COUNT(*) FILTER (WHERE a.stage = 'Screening Failed')::int AS screening_failed,
          COUNT(*) FILTER (WHERE a.stage = 'Interview')::int AS interview,
          COUNT(*) FILTER (WHERE a.stage = 'Selected')::int AS selected,
          COUNT(*) FILTER (WHERE a.stage = 'Rejected')::int AS rejected
        FROM applications a
        WHERE a.job_id = j.id
      ) stats ON true
      ${whereSql}
      ORDER BY ${orderBy}
      ${pageClause}
      `,
      queryVals
    );

    const rows = (result.rows as Array<Record<string, unknown>>).map((row) => ({
      id: Number(row.id),
      title: row.title,
      company: row.company,
      location: row.location,
      status: row.status,
      open_positions: row.open_positions,
      employment_type: row.employment_type,
      experience_requirement: row.experience_requirement,
      description: row.description,
      created_at: row.created_at,
      updated_at: row.updated_at,
      created_by_user_id: row.created_by_user_id != null ? Number(row.created_by_user_id) : null,
      owner_name: row.owner_name ?? null,
      vendor_id: row.vendor_id != null ? Number(row.vendor_id) : null,
      vendor_name: row.vendor_name ?? null,
      can_edit: canManage ? Boolean(row.can_edit) : false,
      application_count: Number(row.application_count ?? 0),
      stage_counts: {
        applied: Number(row.applied_count ?? 0),
        screening: Number(row.screening_count ?? 0),
        screening_failed: Number(row.screening_failed_count ?? 0),
        interview: Number(row.interview_count ?? 0),
        selected: Number(row.selected_count ?? 0),
        rejected: Number(row.rejected_count ?? 0),
      },
    }));

    const headers = new Headers();
    headers.set("X-Total-Count", String(totalCount ?? rows.length));
    return NextResponse.json(rows, { headers });
  } catch (error) {
    console.error("Error fetching jobs", error);
    return NextResponse.json({ error: "Failed to fetch jobs" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const raw = body as Record<string, unknown>;
    const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "";
    const company = typeof raw.company === "string" ? raw.company.trim().slice(0, 200) : "";
    const location = typeof raw.location === "string" ? raw.location.trim().slice(0, 200) : "";

    if (!title || !company || !location) {
      return NextResponse.json({ error: "title, company, and location are required" }, { status: 400 });
    }

    const statusParsed = raw.status !== undefined && raw.status !== null && raw.status !== ""
      ? parseJobStatusStrict(raw.status)
      : { ok: true as const, value: "Open" as const };
    if (!statusParsed.ok) {
      return NextResponse.json({ error: statusParsed.error }, { status: 400 });
    }
    if (jobStatusRequiresDispositionReason(statusParsed.value)) {
      return NextResponse.json(
        { error: `New jobs cannot be created directly as "${statusParsed.value}". Create as Draft or Open first.` },
        { status: 400 }
      );
    }

    const positionsParsed =
      raw.open_positions !== undefined && raw.open_positions !== null && raw.open_positions !== ""
        ? parseOpenPositionsStrict(raw.open_positions)
        : { ok: true as const, value: 1 };
    if (!positionsParsed.ok) {
      return NextResponse.json({ error: positionsParsed.error }, { status: 400 });
    }

    const vendorParsed = await validateAccessibleVendorId(raw.vendor_id, user);
    if (!vendorParsed.ok) {
      return NextResponse.json({ error: vendorParsed.error }, { status: 400 });
    }

    const description =
      typeof raw.description === "string" ? raw.description.slice(0, 40_000) : null;
    const employmentType =
      typeof raw.employment_type === "string" && raw.employment_type.trim()
        ? raw.employment_type.trim().slice(0, 80)
        : "Full Time";
    const experienceRequirement =
      typeof raw.experience_requirement === "string" && raw.experience_requirement.trim()
        ? raw.experience_requirement.trim().slice(0, 120)
        : null;

    const result = await query(
      `
      INSERT INTO jobs (
        title, company, location, status, description, vendor_id,
        open_positions, employment_type, experience_requirement, created_by_user_id, created_at, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
      RETURNING id, title, company, location, status, open_positions, employment_type, experience_requirement, description, created_at, updated_at, vendor_id, created_by_user_id
      `,
      [
        title,
        company,
        location,
        statusParsed.value,
        description,
        vendorParsed.value,
        positionsParsed.value,
        employmentType,
        experienceRequirement,
        user.user_id,
      ]
    );

    const created = result.rows[0] as Record<string, unknown>;
    let vendorName: string | null = null;
    if (vendorParsed.value) {
      const vRes = await query(`SELECT name FROM vendors WHERE id = $1 LIMIT 1`, [vendorParsed.value]);
      vendorName = (vRes.rows[0] as { name?: string } | undefined)?.name ?? null;
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "job.created",
      metadata: {
        job_id: Number(created.id),
        title,
        company,
        status: statusParsed.value,
        open_positions: positionsParsed.value,
      },
    });

    return NextResponse.json(
      {
        ...created,
        id: Number(created.id),
        created_by_user_id: Number(created.created_by_user_id),
        vendor_id: created.vendor_id != null ? Number(created.vendor_id) : null,
        vendor_name: vendorName,
        can_edit: true,
        application_count: 0,
        stage_counts: {
          applied: 0,
          screening: 0,
          screening_failed: 0,
          interview: 0,
          selected: 0,
          rejected: 0,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Error creating job", error);
    return NextResponse.json({ error: "Failed to create job" }, { status: 500 });
  }
}
