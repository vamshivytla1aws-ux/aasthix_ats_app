import { NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { jobAccessPredicate, jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

type ApprovalRow = {
  id: number;
  job_id: number;
  requester_id: number;
  approver_id: number | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  notes: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  job_title?: string;
  job_status?: string;
  requester_email?: string;
  approver_email?: string;
};

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

const VALID_APPROVAL_STATUSES = new Set(["pending", "approved", "rejected", "cancelled"]);

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("jobs.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE_HEADERS });
    const user = auth.access;

    const { searchParams } = new URL(request.url);
    const jobIdRaw = searchParams.get("job_id");
    const statusFilter = searchParams.get("status");
    const actionableOnly = ["1", "true", "yes"].includes((searchParams.get("actionable") || "").toLowerCase());

    if (actionableOnly && user.permissions["approvals.manage"] !== true) {
      return NextResponse.json({ approvals: [] }, { headers: NO_STORE_HEADERS });
    }

    const vals: unknown[] = [user.user_id];
    const wheres: string[] = [
      `(${jobAccessPredicate("j", "$1")} OR ar.approver_id = $1::bigint OR ar.requester_id = $1::bigint)`,
    ];

    if (jobIdRaw !== null && jobIdRaw.trim() !== "") {
      const parsedJobId = parsePositiveInt(jobIdRaw);
      if (!parsedJobId) {
        return NextResponse.json({ error: "Invalid job_id" }, { status: 400, headers: NO_STORE_HEADERS });
      }
      vals.push(parsedJobId);
      wheres.push(`ar.job_id = $${vals.length}`);
    }
    if (statusFilter !== null && statusFilter.trim() !== "") {
      const normalizedStatus = statusFilter.trim().toLowerCase();
      if (!VALID_APPROVAL_STATUSES.has(normalizedStatus)) {
        return NextResponse.json(
          { error: "status must be one of: pending, approved, rejected, cancelled" },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      vals.push(normalizedStatus);
      wheres.push(`ar.status = $${vals.length}`);
    }
    if (actionableOnly) {
      const roleLower = String(user.role || "").toLowerCase();
      const isAdminOrOwner = roleLower === "admin" || roleLower === "workspace_owner" || roleLower === "owner";
      vals.push(isAdminOrOwner);
      wheres.push(`ar.status = 'pending'`);
      wheres.push(`ar.requester_id <> $1::bigint`);
      wheres.push(`(ar.approver_id IS NULL OR ar.approver_id = $1::bigint OR $${vals.length}::boolean)`);
    }

    const selectEmails = actionableOnly ? "" : ",\n        req.email AS requester_email,\n        appr.email AS approver_email";
    const res = await query(
      `
      SELECT
        ar.id, ar.job_id, ar.requester_id, ar.approver_id,
        ar.status, ar.notes, ar.decided_at, ar.created_at, ar.updated_at,
        j.title AS job_title, j.status AS job_status${selectEmails}
      FROM approval_requests ar
      JOIN jobs j ON j.id = ar.job_id
      ${actionableOnly ? "" : "JOIN users req ON req.id = ar.requester_id\n      LEFT JOIN users appr ON appr.id = ar.approver_id"}
      WHERE ${wheres.join(" AND ")}
      ORDER BY ar.created_at DESC
      LIMIT 200
      `,
      vals
    );
    return NextResponse.json({ approvals: res.rows }, { headers: NO_STORE_HEADERS });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json({ approvals: [] }, { headers: NO_STORE_HEADERS });
    }
    console.error("Error listing approvals", e);
    return NextResponse.json({ error: "Failed to list approvals" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const client = await pool.connect();
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsedJobId = parsePositiveInt((body as { job_id?: unknown }).job_id);
    if (!parsedJobId) {
      return NextResponse.json({ error: "job_id is required" }, { status: 400 });
    }

    const rawApproverId = (body as { approver_id?: unknown }).approver_id;
    let validatedApproverId: number | null = null;
    if (rawApproverId !== undefined && rawApproverId !== null && rawApproverId !== "") {
      const parsedApprover = parsePositiveInt(rawApproverId);
      if (!parsedApprover) {
        return NextResponse.json({ error: "Invalid approver_id" }, { status: 400 });
      }
      const approverRes = await client.query(
        `SELECT id FROM users WHERE id = $1 AND COALESCE(is_active, true) = true LIMIT 1`,
        [parsedApprover]
      );
      if (!approverRes.rowCount) {
        return NextResponse.json({ error: "Active approver user not found" }, { status: 400 });
      }
      validatedApproverId = parsedApprover;
    }

    const notes = typeof (body as { notes?: unknown }).notes === "string" ? (body as { notes: string }).notes.trim().slice(0, 1000) || null : null;

    await client.query("BEGIN");
    const jobRes = await client.query(
      `SELECT id, status FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1 FOR UPDATE`,
      [parsedJobId, user.user_id]
    );
    if (!jobRes.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    const job = jobRes.rows[0] as { id: number; status: string };

    const existingPending = await client.query(
      `SELECT id FROM approval_requests WHERE job_id = $1 AND status = 'pending' LIMIT 1`,
      [parsedJobId]
    );
    if (existingPending.rowCount && existingPending.rowCount > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "An approval request is already pending for this job", code: "APPROVAL_ALREADY_PENDING" },
        { status: 409 }
      );
    }

    const insertRes = await client.query(
      `INSERT INTO approval_requests (job_id, requester_id, approver_id, notes)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [parsedJobId, user.user_id, validatedApproverId, notes]
    );
    const approval = insertRes.rows[0] as ApprovalRow;

    if (!job.status || job.status === "Draft") {
      await client.query(
        `UPDATE jobs SET status = 'Pending Approval', updated_at = NOW() WHERE id = $1`,
        [parsedJobId]
      );
    }

    await client.query("COMMIT");
    return NextResponse.json(approval, { status: 201 });
  } catch (e: unknown) {
    await client.query("ROLLBACK").catch(() => undefined);
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json(
        { error: "Approval workflows are temporarily unavailable. Please contact an administrator." },
        { status: 503 }
      );
    }
    console.error("Error submitting approval", e);
    return NextResponse.json({ error: "Failed to submit approval" }, { status: 500 });
  } finally {
    client.release();
  }
}

export async function PATCH(request: Request) {
  const client = await pool.connect();
  try {
    const auth = await requirePermission("approvals.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const approvalId = parsePositiveInt((body as { id?: unknown }).id);
    const action = (body as { action?: unknown }).action;
    const notes = typeof (body as { notes?: unknown }).notes === "string" ? (body as { notes: string }).notes.trim().slice(0, 1000) || null : null;

    if (!approvalId) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    if (action !== "approve" && action !== "reject" && action !== "cancel") {
      return NextResponse.json(
        { error: 'action must be "approve", "reject", or "cancel"', code: "INVALID_APPROVAL_ACTION" },
        { status: 400 }
      );
    }

    const roleLower = (user.role || "").toLowerCase();
    const isAdminOrOwner = roleLower === "admin" || roleLower === "workspace_owner" || roleLower === "owner";

    await client.query("BEGIN");
    const arRes = await client.query(
      `SELECT ar.*, j.status AS job_status, j.created_by_user_id AS job_owner_id
       FROM approval_requests ar
       JOIN jobs j ON j.id = ar.job_id
       WHERE ar.id = $1
         AND (${jobAccessPredicate("j", "$2")} OR ar.approver_id = $2::bigint OR ar.requester_id = $2::bigint)
       LIMIT 1
       FOR UPDATE`,
      [approvalId, user.user_id]
    );
    if (!arRes.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Approval request not found" }, { status: 404 });
    }
    const ar = arRes.rows[0] as ApprovalRow & { job_owner_id: number };

    if (ar.status !== "pending") {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: `Cannot ${action} — request is already "${ar.status}"`, code: "APPROVAL_NOT_PENDING" },
        { status: 400 }
      );
    }

    if (action === "cancel") {
      if (Number(ar.requester_id) !== user.user_id && !isAdminOrOwner) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Only the requester or admin can cancel" }, { status: 403 });
      }
    } else {
      // Prevent self-approval unless caller is explicitly workspace_owner/admin fallback? Strictly block self-approval!
      if (Number(ar.requester_id) === user.user_id) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "You cannot approve or reject your own approval request.", code: "SELF_APPROVAL_BLOCKED" },
          { status: 403 }
        );
      }
      if (ar.approver_id != null && Number(ar.approver_id) !== user.user_id && !isAdminOrOwner) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "Only the assigned approver or admin can decide this request.", code: "APPROVER_MISMATCH" },
          { status: 403 }
        );
      }
    }

    const newStatus = action === "approve" ? "approved" : action === "reject" ? "rejected" : "cancelled";

    const updateRes = await client.query(
      `UPDATE approval_requests
       SET status = $1, approver_id = $2, notes = COALESCE($3, notes), decided_at = NOW(), updated_at = NOW()
       WHERE id = $4 AND status = 'pending'
       RETURNING *`,
      [newStatus, user.user_id, notes, approvalId]
    );
    if (!updateRes.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Approval request already processed" }, { status: 409 });
    }
    const updated = updateRes.rows[0] as ApprovalRow;

    if (action === "approve") {
      await client.query(
        `UPDATE jobs SET status = 'Open', updated_at = NOW() WHERE id = $1`,
        [ar.job_id]
      );
    } else if (action === "reject") {
      await client.query(
        `UPDATE jobs SET status = 'Draft', updated_at = NOW() WHERE id = $1`,
        [ar.job_id]
      );
    } else if (action === "cancel") {
      await client.query(
        `UPDATE jobs SET status = 'Draft', updated_at = NOW() WHERE id = $1 AND status = 'Pending Approval'`,
        [ar.job_id]
      );
    }

    await client.query("COMMIT");

    await writeAuditLog({
      actorUserId: user.user_id,
      action: "job.status_changed",
      metadata: {
        job_id: ar.job_id,
        approval_id: approvalId,
        approval_action: action,
        new_status: action === "approve" ? "Open" : "Draft",
      },
    });

    return NextResponse.json(updated);
  } catch (e: unknown) {
    await client.query("ROLLBACK").catch(() => undefined);
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json(
        { error: "Approval workflows are temporarily unavailable. Please contact an administrator." },
        { status: 503 }
      );
    }
    console.error("Error updating approval", e);
    return NextResponse.json({ error: "Failed to update approval" }, { status: 500 });
  } finally {
    client.release();
  }
}
