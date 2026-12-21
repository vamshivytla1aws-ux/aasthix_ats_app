import { query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";

export async function listPerformanceCycles() {
  const res = await query(`SELECT * FROM performance_cycles ORDER BY end_date DESC, id DESC`, []);
  return res.rows;
}

export async function listPerformanceGoals(
  cycleId?: number,
  scope?: { actorUserId: number; role: string; permissions?: Record<string, boolean> },
) {
  const values: number[] = [];
  const conditions: string[] = [];
  if (cycleId && cycleId > 0) { values.push(cycleId); conditions.push(`g.cycle_id = $${values.length}`); }
  if (scope) {
    const normalizedRole = String(scope.role || "").toLowerCase();
    const hasAll =
      normalizedRole === "admin" ||
      normalizedRole === "workspace_owner" ||
      Boolean(scope.permissions?.["performance.view_all"]);
    const hasTeam = Boolean(scope.permissions?.["performance.view_team"]);
    if (!hasAll) {
      values.push(scope.actorUserId);
      if (hasTeam) {
        conditions.push(`(u.reporting_manager_user_id = $${values.length} OR g.employee_id = $${values.length})`);
      } else {
        conditions.push(`g.employee_id = $${values.length}`);
      }
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const res = await query(
    `
      SELECT
        g.*,
        COALESCE(u.full_name, '') AS employee_name
      FROM performance_goals g
      JOIN users u ON u.id = g.employee_id
      ${where}
      ORDER BY g.created_at DESC
    `,
    values,
  );
  return res.rows;
}

export async function createPerformanceCycle(input: {
  name: string;
  startDate: string;
  endDate: string;
  actorUserId: number;
}) {
  const ins = await query(
    `
      INSERT INTO performance_cycles
      (name, start_date, end_date, status, created_by_user_id, created_at, updated_at)
      VALUES ($1,$2::date,$3::date,'open',$4,NOW(),NOW())
      RETURNING id
    `,
    [input.name, input.startDate, input.endDate, input.actorUserId],
  );
  const id = Number(ins.rows[0]?.id || 0);
  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: "hrms.performance.cycle.created",
    metadata: { cycle_id: id, name: input.name },
  });
  return id;
}

export async function createPerformanceGoal(input: {
  cycleId: number;
  employeeId: number;
  title: string;
  description: string;
  weightPercent: number;
  actorUserId: number;
}) {
  const ins = await query(
    `
      INSERT INTO performance_goals
      (cycle_id, employee_id, title, description, weight_percent, created_by_user_id, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,NOW(),NOW())
      RETURNING id
    `,
    [input.cycleId, input.employeeId, input.title, input.description, input.weightPercent, input.actorUserId],
  );
  const id = Number(ins.rows[0]?.id || 0);
  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: "hrms.performance.goal.created",
    metadata: { goal_id: id, cycle_id: input.cycleId, employee_id: input.employeeId },
  });
  return id;
}

export async function listPerformanceReviews(params: {
  actorUserId: number;
  role: string;
  cycleId?: number;
  permissions?: Record<string, boolean>;
}) {
  const values: Array<number> = [];
  const where: string[] = [];
  let idx = 1;
  const normalizedRole = String(params.role || "").toLowerCase();
  const hasAll =
    normalizedRole === "admin" ||
    normalizedRole === "workspace_owner" ||
    Boolean(params.permissions?.["performance.view_all"]);
  const hasTeam = Boolean(params.permissions?.["performance.view_team"]);

  if (hasAll) {
    // full access
  } else if (hasTeam) {
    where.push(`(u.reporting_manager_user_id = $${idx} OR r.employee_id = $${idx})`);
    idx += 1;
    values.push(params.actorUserId);
  } else {
    where.push(`r.employee_id = $${idx++}`);
    values.push(params.actorUserId);
  }
  if (params.cycleId && Number(params.cycleId) > 0) {
    where.push(`r.cycle_id = $${idx++}`);
    values.push(Number(params.cycleId));
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await query(
    `
      SELECT
        r.*,
        COALESCE(u.full_name, '') AS employee_name,
        COALESCE(c.name, '') AS cycle_name
      FROM performance_reviews r
      JOIN users u ON u.id = r.employee_id
      JOIN performance_cycles c ON c.id = r.cycle_id
      ${whereSql}
      ORDER BY r.updated_at DESC, r.id DESC
    `,
    values,
  );
  return res.rows;
}

export async function upsertPerformanceReview(input: {
  cycleId: number;
  employeeId: number;
  selfReview?: Record<string, unknown>;
  managerReview?: Record<string, unknown>;
  hrReview?: Record<string, unknown>;
  rating?: number | null;
  recommendation?: string | null;
  status?: string;
  actorUserId: number;
}) {
  const upsert = await query(
    `
      INSERT INTO performance_reviews
      (cycle_id, employee_id, self_review, manager_review, hr_review, rating, recommendation, status, updated_at, created_at)
      VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8,NOW(),NOW())
      ON CONFLICT (cycle_id, employee_id)
      DO UPDATE SET
        self_review = CASE WHEN EXCLUDED.self_review = '{}'::jsonb THEN performance_reviews.self_review ELSE EXCLUDED.self_review END,
        manager_review = CASE WHEN EXCLUDED.manager_review = '{}'::jsonb THEN performance_reviews.manager_review ELSE EXCLUDED.manager_review END,
        hr_review = CASE WHEN EXCLUDED.hr_review = '{}'::jsonb THEN performance_reviews.hr_review ELSE EXCLUDED.hr_review END,
        rating = COALESCE(EXCLUDED.rating, performance_reviews.rating),
        recommendation = COALESCE(EXCLUDED.recommendation, performance_reviews.recommendation),
        status = EXCLUDED.status,
        updated_at = NOW()
      RETURNING id
    `,
    [
      input.cycleId,
      input.employeeId,
      JSON.stringify(input.selfReview || {}),
      JSON.stringify(input.managerReview || {}),
      JSON.stringify(input.hrReview || {}),
      input.rating == null ? null : Number(input.rating),
      input.recommendation || null,
      input.status || "submitted",
    ],
  );
  const id = Number(upsert.rows[0]?.id || 0);
  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: "hrms.performance.review.upserted",
    metadata: { review_id: id, cycle_id: input.cycleId, employee_id: input.employeeId, status: input.status || "submitted" },
  });
  return id;
}

export async function listPeerFeedback(params: {
  actorUserId: number;
  role: string;
  cycleId?: number;
  permissions?: Record<string, boolean>;
}) {
  try {
    const values: number[] = [];
    const where: string[] = [];
    const normalizedRole = String(params.role || "").toLowerCase();
    const hasAll =
      normalizedRole === "admin" ||
      normalizedRole === "workspace_owner" ||
      Boolean(params.permissions?.["performance.view_all"]);
    const hasTeam = Boolean(params.permissions?.["performance.view_team"]);

    if (!hasAll) {
      values.push(params.actorUserId);
      if (hasTeam) {
        where.push(`(u.reporting_manager_user_id = $${values.length} OR f.employee_id = $${values.length} OR f.reviewer_user_id = $${values.length})`);
      } else {
        where.push(`(f.employee_id = $${values.length} OR f.reviewer_user_id = $${values.length})`);
      }
    }
    if (params.cycleId && params.cycleId > 0) {
      values.push(params.cycleId);
      where.push(`f.cycle_id = $${values.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const res = await query(
      `SELECT
         f.*,
         COALESCE(u.full_name, '') AS employee_name,
         COALESCE(ru.full_name, '') AS reviewer_name,
         COALESCE(c.name, '') AS cycle_name
       FROM performance_peer_feedback f
       JOIN users u ON u.id = f.employee_id
       JOIN users ru ON ru.id = f.reviewer_user_id
       JOIN performance_cycles c ON c.id = f.cycle_id
       ${whereSql}
       ORDER BY f.updated_at DESC, f.id DESC`,
      values,
    );
    return res.rows;
  } catch (err: any) {
    if (err?.code === "42P01") return [];
    throw err;
  }
}

export async function upsertPeerFeedback(input: {
  cycleId: number;
  employeeId: number;
  reviewerUserId: number;
  relationship: "peer" | "direct_report" | "cross_functional" | "manager";
  strengths?: string | null;
  growthAreas?: string | null;
  rating?: number | null;
}) {
  if (input.employeeId === input.reviewerUserId) {
    throw new Error("Use self-review for your own feedback.");
  }
  const ratingVal =
    input.rating == null || !Number.isFinite(Number(input.rating))
      ? null
      : Math.min(5, Math.max(1, Number(input.rating)));
  const res = await query(
    `INSERT INTO performance_peer_feedback
       (cycle_id, employee_id, reviewer_user_id, relationship, strengths, growth_areas, rating, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
     ON CONFLICT (cycle_id, employee_id, reviewer_user_id)
     DO UPDATE SET
       relationship = EXCLUDED.relationship,
       strengths = EXCLUDED.strengths,
       growth_areas = EXCLUDED.growth_areas,
       rating = EXCLUDED.rating,
       updated_at = NOW()
     RETURNING id`,
    [
      input.cycleId,
      input.employeeId,
      input.reviewerUserId,
      input.relationship,
      input.strengths?.trim() || null,
      input.growthAreas?.trim() || null,
      ratingVal,
    ],
  );
  const id = Number(res.rows[0]?.id || 0);
  await writeAuditLog({
    actorUserId: input.reviewerUserId,
    action: "hrms.performance.peer_feedback.saved",
    metadata: { feedback_id: id, cycle_id: input.cycleId, employee_id: input.employeeId, relationship: input.relationship },
  });
  return id;
}
