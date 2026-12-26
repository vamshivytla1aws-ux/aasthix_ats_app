import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import {
  jobStatusRequiresDispositionReason,
  recordDispositionEvent,
  validateDispositionReason,
} from "@/lib/dispositionAudit";
import { validateStatusTransition } from "@/lib/jobStatusTransitions";
import { jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";
import {
  cancelGoogleMeetEventsForJobs,
  parseJobStatusStrict,
  parseOpenPositionsStrict,
  validateAccessibleVendorId,
} from "@/lib/jobs/validation";

function isManageRole(access: { role: string; permissions: Record<string, boolean> }) {
  const roleLower = (access.role || "").toLowerCase();
  return (
    roleLower === "admin" ||
    roleLower === "workspace_owner" ||
    roleLower === "owner" ||
    access.permissions["jobs.manage"] === true
  );
}

export async function GET(
  _request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requirePermission("jobs.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const id = parsePositiveInt(params.id);
    if (!id) {
      return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
    }

    const canManage = isManageRole(auth.access);
    const canEditExpr = canManage ? jobEditPredicate("j", "$2") : "FALSE";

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
        j.pipeline_wip_limits,
        v.name AS vendor_name,
        owner_u.full_name AS owner_name,
        ${canEditExpr} AS can_edit
      FROM jobs j
      LEFT JOIN vendors v ON v.id = j.vendor_id
      LEFT JOIN users owner_u ON owner_u.id = j.created_by_user_id
      WHERE j.id = $1
      LIMIT 1
      `,
      [id, auth.access.user_id]
    );

    if (result.rows.length === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const row = result.rows[0] as Record<string, unknown>;
    return NextResponse.json({
      ...row,
      id: Number(row.id),
      created_by_user_id: row.created_by_user_id != null ? Number(row.created_by_user_id) : null,
      vendor_id: row.vendor_id != null ? Number(row.vendor_id) : null,
      can_edit: canManage ? Boolean(row.can_edit) : false,
    });
  } catch (error) {
    console.error("Error fetching job", error);
    return NextResponse.json({ error: "Failed to fetch job" }, { status: 500 });
  }
}

export async function PUT(
  request: Request,
  { params }: { params: { id: string } }
) {
  const client = await pool.connect();
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const id = parsePositiveInt(params.id);
    if (!id) {
      return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const raw = body as Record<string, unknown>;
    const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "";
    const company = typeof raw.company === "string" ? raw.company.trim().slice(0, 200) : "";
    const location = typeof raw.location === "string" ? raw.location.trim().slice(0, 200) : "";
    if (!title || !company || !location) {
      return NextResponse.json({ error: "title, company and location are required" }, { status: 400 });
    }

    const hasExplicitStatus = raw.status !== undefined && raw.status !== null && raw.status !== "";
    const statusParsed = hasExplicitStatus
      ? parseJobStatusStrict(raw.status)
      : { ok: true as const, value: "" };
    if (!statusParsed.ok) {
      return NextResponse.json({ error: statusParsed.error }, { status: 400 });
    }

    const positionsParsed = parseOpenPositionsStrict(raw.open_positions ?? 1);
    if (!positionsParsed.ok) {
      return NextResponse.json({ error: positionsParsed.error }, { status: 400 });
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

    await client.query("BEGIN");
    const prevPut = await client.query(
      `SELECT status, vendor_id FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1 FOR UPDATE`,
      [id, user.user_id]
    );
    if (prevPut.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    const prevRowPut = prevPut.rows[0] as { status: string; vendor_id: number | string | null };
    const prevStatusPut = String(prevRowPut.status || "Open");
    const prevVendorIdPut = prevRowPut.vendor_id != null ? Number(prevRowPut.vendor_id) : null;
    const newStatusPut = hasExplicitStatus ? statusParsed.value : prevStatusPut;

    // Preserve existing vendor_id when unchanged so Recruiters blocked from vendors.* can still edit jobs
    const requestedVendorRaw = raw.vendor_id;
    const requestedVendorNum =
      requestedVendorRaw === null || requestedVendorRaw === undefined || requestedVendorRaw === ""
        ? null
        : Number(requestedVendorRaw);
    const vendorUnchanged = requestedVendorNum === prevVendorIdPut;
    let resolvedVendorId: number | null = prevVendorIdPut;
    if (!vendorUnchanged) {
      const vendorParsed = await validateAccessibleVendorId(requestedVendorRaw, user);
      if (!vendorParsed.ok) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: vendorParsed.error }, { status: 400 });
      }
      resolvedVendorId = vendorParsed.value;
    }

    const statusChangingPut = newStatusPut.toLowerCase() !== prevStatusPut.toLowerCase();

    if (statusChangingPut) {
      const tv = validateStatusTransition(prevStatusPut, newStatusPut);
      if (!tv.ok) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: tv.message, code: tv.code, from: tv.from, to: tv.to, allowed: tv.allowed },
          { status: 400 }
        );
      }
    }

    const needsDispositionPut =
      statusChangingPut && jobStatusRequiresDispositionReason(newStatusPut);
    let validatedPutReasonId: number | null = null;
    if (needsDispositionPut) {
      const rid = parsePositiveInt(raw.disposition_reason_id);
      if (!rid) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "disposition_reason_id is required when setting job status to Closed, Filled, or On Hold" },
          { status: 400 }
        );
      }
      const v = await validateDispositionReason(rid, ["job_close"]);
      if (!v.ok) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: v.error }, { status: 400 });
      }
      validatedPutReasonId = rid;
    }

    const result = await client.query(
      `
      UPDATE jobs
      SET
        title = $1,
        company = $2,
        location = $3,
        status = $4,
        description = $5,
        vendor_id = $6,
        open_positions = $7,
        employment_type = $8,
        experience_requirement = $9,
        updated_at = NOW()
      WHERE id = $10
        AND ${jobEditPredicate("jobs", "$11")}
      RETURNING id, title, company, location, status, open_positions, employment_type, experience_requirement, description, created_at, updated_at, vendor_id, pipeline_wip_limits
      `,
      [
        title,
        company,
        location,
        newStatusPut,
        description,
        resolvedVendorId,
        positionsParsed.value,
        employmentType,
        experienceRequirement,
        id,
        user.user_id,
      ]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const putRow = result.rows[0] as { status: string };
    await client.query("COMMIT");

    if (needsDispositionPut && validatedPutReasonId !== null) {
      try {
        await recordDispositionEvent({
          userId: user.user_id,
          entityType: "job",
          entityId: id,
          reasonId: validatedPutReasonId,
          metadata: { previous_status: prevStatusPut, new_status: putRow.status, source: "job_put" },
        });
      } catch (e: unknown) {
        if ((e as { code?: string })?.code !== "42P01") throw e;
      }
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: statusChangingPut ? "job.status_changed" : "job.updated",
      metadata: {
        job_id: id,
        previous_status: prevStatusPut,
        new_status: putRow.status,
      },
    });

    return NextResponse.json(putRow);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Error updating job", error);
    return NextResponse.json({ error: "Failed to update job" }, { status: 500 });
  } finally {
    client.release();
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: { id: string } }
) {
  const client = await pool.connect();
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const id = parsePositiveInt(params.id);
    if (!id) {
      return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const raw = body as {
      status?: unknown;
      open_positions?: unknown;
      disposition_reason_id?: unknown;
      pipeline_wip_limits?: unknown;
    };

    let newStatusCanonical: string | null = null;
    if (raw.status !== undefined && raw.status !== null && raw.status !== "") {
      const sp = parseJobStatusStrict(raw.status);
      if (!sp.ok) return NextResponse.json({ error: sp.error }, { status: 400 });
      newStatusCanonical = sp.value;
    }

    let parsedPositions: number | null = null;
    if (raw.open_positions !== undefined && raw.open_positions !== null) {
      const pp = parseOpenPositionsStrict(raw.open_positions);
      if (!pp.ok) return NextResponse.json({ error: pp.error }, { status: 400 });
      parsedPositions = pp.value;
    }

    let wipSqlValue: string | null | undefined = undefined;
    if (raw.pipeline_wip_limits !== undefined) {
      if (raw.pipeline_wip_limits === null) {
        wipSqlValue = null;
      } else if (typeof raw.pipeline_wip_limits === "object" && !Array.isArray(raw.pipeline_wip_limits)) {
        const cleaned: Record<string, number> = {};
        for (const [k, v] of Object.entries(raw.pipeline_wip_limits as Record<string, unknown>)) {
          if (typeof v !== "number" || !Number.isFinite(v) || v < 1) continue;
          cleaned[String(k).slice(0, 60)] = Math.min(500, Math.trunc(v));
        }
        wipSqlValue = JSON.stringify(cleaned);
      } else {
        return NextResponse.json({ error: "pipeline_wip_limits must be an object or null" }, { status: 400 });
      }
    }

    await client.query("BEGIN");
    const prevRes = await client.query(
      `SELECT status FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1 FOR UPDATE`,
      [id, user.user_id]
    );
    if (prevRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    const prevStatus = String((prevRes.rows[0] as { status: string }).status || "");
    const statusChanging =
      newStatusCanonical !== null && newStatusCanonical.toLowerCase() !== prevStatus.toLowerCase();

    if (statusChanging && newStatusCanonical !== null) {
      const tv = validateStatusTransition(prevStatus, newStatusCanonical);
      if (!tv.ok) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: tv.message, code: tv.code, from: tv.from, to: tv.to, allowed: tv.allowed },
          { status: 400 }
        );
      }
    }

    const needsDisposition =
      statusChanging && newStatusCanonical !== null && jobStatusRequiresDispositionReason(newStatusCanonical);
    let validatedReasonId: number | null = null;
    if (needsDisposition) {
      const rid = parsePositiveInt(raw.disposition_reason_id);
      if (!rid) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "disposition_reason_id is required when setting job status to Closed, Filled, or On Hold" },
          { status: 400 }
        );
      }
      const v = await validateDispositionReason(rid, ["job_close"]);
      if (!v.ok) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: v.error }, { status: 400 });
      }
      validatedReasonId = rid;
    }

    const sets: string[] = [];
    const vals: unknown[] = [];
    if (newStatusCanonical !== null) {
      vals.push(newStatusCanonical);
      sets.push(`status = $${vals.length}`);
    }
    if (parsedPositions !== null) {
      vals.push(parsedPositions);
      sets.push(`open_positions = $${vals.length}`);
    }
    if (wipSqlValue !== undefined) {
      if (wipSqlValue === null) {
        vals.push(null);
        sets.push(`pipeline_wip_limits = $${vals.length}`);
      } else {
        vals.push(wipSqlValue);
        sets.push(`pipeline_wip_limits = $${vals.length}::jsonb`);
      }
    }

    if (sets.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "No valid fields to update" }, { status: 400 });
    }

    vals.push(id);
    const idPh = `$${vals.length}`;
    vals.push(user.user_id);
    const userPh = `$${vals.length}`;

    const result = await client.query(
      `
      UPDATE jobs
      SET ${sets.join(", ")}, updated_at = NOW()
      WHERE id = ${idPh}
        AND ${jobEditPredicate("jobs", userPh)}
      RETURNING id, title, company, location, status, open_positions, employment_type, experience_requirement, description, created_at, updated_at, vendor_id, pipeline_wip_limits
      `,
      vals
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const row = result.rows[0] as { status: string };
    await client.query("COMMIT");

    if (needsDisposition && validatedReasonId !== null) {
      try {
        await recordDispositionEvent({
          userId: user.user_id,
          entityType: "job",
          entityId: id,
          reasonId: validatedReasonId,
          metadata: { previous_status: prevStatus, new_status: row.status, source: "job_patch" },
        });
      } catch (e: unknown) {
        if ((e as { code?: string })?.code !== "42P01") throw e;
      }
    }

    await writeAuditLog({
      actorUserId: user.user_id,
      action: statusChanging ? "job.status_changed" : "job.updated",
      metadata: {
        job_id: id,
        previous_status: prevStatus,
        new_status: row.status,
      },
    });

    return NextResponse.json(row);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Error patching job", error);
    return NextResponse.json({ error: "Failed to update job" }, { status: 500 });
  } finally {
    client.release();
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const id = parsePositiveInt(params.id);
    if (!id) {
      return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
    }

    const accessCheck = await query(
      `SELECT id, title, company FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1`,
      [id, auth.access.user_id]
    );
    if (accessCheck.rowCount === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    const existing = accessCheck.rows[0] as { id: number; title: string; company: string };

    // Cancel linked Google Meet invites before cascading delete
    const meetCancel = await cancelGoogleMeetEventsForJobs([id]);

    const result = await query(
      `DELETE FROM jobs WHERE id = $1 AND ${jobEditPredicate("jobs", "$2")} RETURNING id`,
      [id, auth.access.user_id]
    );
    if (result.rows.length === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    await writeAuditLog({
      actorUserId: auth.access.user_id,
      action: "job.deleted",
      metadata: {
        job_id: id,
        title: existing.title,
        company: existing.company,
        meet_cancelled: meetCancel.cancelled,
        meet_cancel_failed: meetCancel.failed,
      },
    });

    return NextResponse.json({ success: true, meet_cancelled: meetCancel.cancelled });
  } catch (error) {
    console.error("Error deleting job", error);
    return NextResponse.json({ error: "Failed to delete job" }, { status: 500 });
  }
}
