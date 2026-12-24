import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { isJobTeamRole, type JobTeamRow } from "@/lib/jobTeam";
import { jobAccessPredicate, jobEditPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { writeAuditLog } from "@/lib/auditLog";

/**
 * GET    /api/job-team?job_id=N   — list team members for an accessible job
 * GET    /api/job-team?user_id=N  — list jobs a user is on (self or owner/admin scope)
 * POST   /api/job-team            — add member (strict jobEditPredicate)
 * DELETE /api/job-team            — remove member (strict jobEditPredicate)
 */

export async function GET(request: Request) {
  try {
    const auth = await requirePermission("jobs.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.access;

    const { searchParams } = new URL(request.url);
    const jobIdParam = searchParams.get("job_id");
    const userIdParam = searchParams.get("user_id");

    const parsedJobId = jobIdParam !== null && jobIdParam.trim() !== "" ? parsePositiveInt(jobIdParam) : null;
    const parsedUserId = userIdParam !== null && userIdParam.trim() !== "" ? parsePositiveInt(userIdParam) : null;

    if (jobIdParam !== null && jobIdParam.trim() !== "" && !parsedJobId) {
      return NextResponse.json({ error: "Invalid job_id" }, { status: 400 });
    }
    if (userIdParam !== null && userIdParam.trim() !== "" && !parsedUserId) {
      return NextResponse.json({ error: "Invalid user_id" }, { status: 400 });
    }
    if (!parsedJobId && !parsedUserId) {
      return NextResponse.json({ error: "Provide job_id or user_id" }, { status: 400 });
    }

    const vals: unknown[] = [user.user_id];
    const wheres: string[] = [jobAccessPredicate("j", "$1")];

    if (parsedJobId) {
      vals.push(parsedJobId);
      wheres.push(`jt.job_id = $${vals.length}`);
    }
    if (parsedUserId) {
      vals.push(parsedUserId);
      wheres.push(`jt.user_id = $${vals.length}`);
    }

    const res = await query(
      `SELECT jt.id, jt.job_id, jt.user_id, jt.role, jt.created_at,
              u.email AS user_email, u.full_name AS user_name,
              j.title AS job_title
       FROM job_team jt
       JOIN users u ON u.id = jt.user_id
       JOIN jobs j ON j.id = jt.job_id
       WHERE ${wheres.join(" AND ")}
       ORDER BY jt.job_id, jt.role, jt.created_at
       LIMIT 200`,
      vals
    );

    return NextResponse.json({ members: res.rows });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json({ members: [] });
    }
    console.error("job-team GET", e);
    return NextResponse.json({ error: "Failed to list team" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const actor = auth.access;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const jobId = parsePositiveInt((body as { job_id?: unknown }).job_id);
    const targetUserId = parsePositiveInt((body as { user_id?: unknown }).user_id);
    const role = typeof (body as { role?: unknown }).role === "string" ? (body as { role: string }).role.trim() : "";

    if (!jobId) return NextResponse.json({ error: "job_id is required" }, { status: 400 });
    if (!targetUserId) return NextResponse.json({ error: "user_id is required" }, { status: 400 });
    if (!role || !isJobTeamRole(role)) {
      return NextResponse.json(
        { error: "role must be one of: hiring_manager, recruiter, coordinator, sourcer, observer" },
        { status: 400 }
      );
    }

    const jobCheck = await query(
      `SELECT id FROM jobs j WHERE j.id = $1 AND ${jobEditPredicate("j", "$2")} LIMIT 1`,
      [jobId, actor.user_id]
    );
    if (!jobCheck.rowCount) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const userCheck = await query(
      `SELECT id FROM users WHERE id = $1 AND COALESCE(is_active, true) = true LIMIT 1`,
      [targetUserId]
    );
    if (!userCheck.rowCount) {
      return NextResponse.json({ error: "Active user not found" }, { status: 404 });
    }

    const res = await query(
      `INSERT INTO job_team (job_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (job_id, user_id, role) DO NOTHING
       RETURNING id, job_id, user_id, role, created_at`,
      [jobId, targetUserId, role]
    );

    if (!res.rowCount) {
      const existing = await query(
        `SELECT id, job_id, user_id, role, created_at FROM job_team
         WHERE job_id = $1 AND user_id = $2 AND role = $3 LIMIT 1`,
        [jobId, targetUserId, role]
      );
      return NextResponse.json(existing.rows[0] as JobTeamRow);
    }

    await writeAuditLog({
      actorUserId: actor.user_id,
      action: "job.team_updated",
      metadata: { op: "add", job_id: jobId, user_id: targetUserId, role },
    });

    return NextResponse.json(res.rows[0], { status: 201 });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json(
        { error: "job_team table not found — run migration 0040_job_team.sql" },
        { status: 500 }
      );
    }
    console.error("job-team POST", e);
    return NextResponse.json({ error: "Failed to add team member" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const actor = auth.access;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const rowId = parsePositiveInt((body as { id?: unknown }).id);
    const jobId = parsePositiveInt((body as { job_id?: unknown }).job_id);
    const targetUserId = parsePositiveInt((body as { user_id?: unknown }).user_id);
    const role = typeof (body as { role?: unknown }).role === "string" ? (body as { role: string }).role.trim() : "";

    let res;
    if (rowId) {
      res = await query(
        `DELETE FROM job_team jt
         USING jobs j
         WHERE jt.id = $1
           AND j.id = jt.job_id
           AND ${jobEditPredicate("j", "$2")}
         RETURNING jt.id, jt.job_id, jt.user_id, jt.role`,
        [rowId, actor.user_id]
      );
    } else if (jobId && targetUserId && role) {
      res = await query(
        `DELETE FROM job_team jt
         USING jobs j
         WHERE jt.job_id = $1
           AND jt.user_id = $2
           AND jt.role = $3
           AND j.id = jt.job_id
           AND ${jobEditPredicate("j", "$4")}
         RETURNING jt.id, jt.job_id, jt.user_id, jt.role`,
        [jobId, targetUserId, role, actor.user_id]
      );
    } else {
      return NextResponse.json(
        { error: "Provide id, or job_id + user_id + role" },
        { status: 400 }
      );
    }

    if (!res.rowCount) {
      return NextResponse.json({ error: "Team member not found" }, { status: 404 });
    }

    const removed = res.rows[0] as { job_id: number; user_id: number; role: string };
    await writeAuditLog({
      actorUserId: actor.user_id,
      action: "job.team_updated",
      metadata: { op: "remove", job_id: removed.job_id, user_id: removed.user_id, role: removed.role },
    });

    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "42P01") {
      return NextResponse.json({ error: "job_team table not found" }, { status: 500 });
    }
    console.error("job-team DELETE", e);
    return NextResponse.json({ error: "Failed to remove team member" }, { status: 500 });
  }
}
