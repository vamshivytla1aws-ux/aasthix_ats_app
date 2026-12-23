import { pool, query } from "@/lib/db";
import { writeAuditLog } from "@/lib/auditLog";

export type ShiftRuleInput = {
  userId: number;
  shiftName: string;
  startTime: string;
  endTime: string;
  lateGraceMinutes: number;
  earlyLogoutGraceMinutes: number;
  halfDayMinutes: number;
  overtimeAfterMinutes: number;
  wfhAllowed: boolean;
};

export async function listShiftRules(
  actorUserId: number,
  role: string,
  userId?: number,
  permissions?: Record<string, boolean>,
) {
  const values: Array<number> = [];
  let where = "";
  const normalizedRole = String(role || "").toLowerCase();
  const hasAll =
    normalizedRole === "admin" ||
    normalizedRole === "workspace_owner" ||
    Boolean(permissions?.["attendance.view_all"] || permissions?.["attendance_rules.manage"]);
  const hasTeam =
    normalizedRole === "hiring_manager" ||
    normalizedRole === "manager" ||
    Boolean(permissions?.["attendance.view_team"]);

  if (hasAll) {
    if (userId && Number(userId) > 0) {
      where = "WHERE r.user_id = $1";
      values.push(Number(userId));
    }
  } else if (hasTeam) {
    where = "WHERE (u.reporting_manager_user_id = $1 OR r.user_id = $1)";
    values.push(actorUserId);
    if (userId && Number(userId) > 0) {
      where += " AND r.user_id = $2";
      values.push(Number(userId));
    }
  } else {
    where = "WHERE r.user_id = $1";
    values.push(actorUserId);
  }

  const res = await query(
    `
      SELECT
        r.*,
        COALESCE(u.full_name, '') AS user_name
      FROM attendance_shift_rules r
      JOIN users u ON u.id = r.user_id
      ${where}
      ORDER BY LOWER(u.full_name) ASC
    `,
    values,
  );
  return res.rows;
}

export async function upsertShiftRule(input: ShiftRuleInput, actorUserId: number) {
  await query(
    `
      INSERT INTO attendance_shift_rules
      (user_id, shift_name, start_time, end_time, late_grace_minutes, early_logout_grace_minutes, half_day_minutes, overtime_after_minutes, wfh_allowed, updated_by_user_id, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
      ON CONFLICT (user_id)
      DO UPDATE SET
        shift_name = EXCLUDED.shift_name,
        start_time = EXCLUDED.start_time,
        end_time = EXCLUDED.end_time,
        late_grace_minutes = EXCLUDED.late_grace_minutes,
        early_logout_grace_minutes = EXCLUDED.early_logout_grace_minutes,
        half_day_minutes = EXCLUDED.half_day_minutes,
        overtime_after_minutes = EXCLUDED.overtime_after_minutes,
        wfh_allowed = EXCLUDED.wfh_allowed,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at = NOW()
    `,
    [
      input.userId,
      input.shiftName,
      input.startTime,
      input.endTime,
      Math.max(0, Math.floor(input.lateGraceMinutes)),
      Math.max(0, Math.floor(input.earlyLogoutGraceMinutes)),
      Math.max(0, Math.floor(input.halfDayMinutes)),
      Math.max(0, Math.floor(input.overtimeAfterMinutes)),
      Boolean(input.wfhAllowed),
      actorUserId,
    ],
  );
  await writeAuditLog({
    actorUserId,
    action: "hrms.attendance_rule.updated",
    metadata: { user_id: input.userId, shift_name: input.shiftName },
  });
}

export async function createCorrectionRequest(input: {
  userId: number;
  attendanceDate: string;
  requestedCheckIn?: string | null;
  requestedCheckOut?: string | null;
  reason: string;
  managerUserId?: number | null;
}) {
  const ins = await query(
    `
      INSERT INTO attendance_corrections
      (user_id, attendance_date, requested_check_in, requested_check_out, reason, manager_user_id, status, created_at, updated_at)
      VALUES ($1,$2::date,$3::timestamptz,$4::timestamptz,$5,$6,'pending',NOW(),NOW())
      RETURNING id
    `,
    [
      input.userId,
      input.attendanceDate,
      input.requestedCheckIn || null,
      input.requestedCheckOut || null,
      input.reason,
      input.managerUserId || null,
    ],
  );
  return Number(ins.rows[0]?.id || 0);
}

export async function listCorrectionRequests(
  actorUserId: number,
  role: string,
  permissions?: Record<string, boolean>,
) {
  const values: Array<number> = [];
  let where = "";
  const normalizedRole = String(role || "").toLowerCase();
  const hasAll =
    normalizedRole === "admin" ||
    normalizedRole === "workspace_owner" ||
    Boolean(permissions?.["attendance_corrections.manage"] || permissions?.["attendance.view_all"]);
  const hasTeam =
    normalizedRole === "hiring_manager" ||
    normalizedRole === "manager" ||
    Boolean(permissions?.["attendance.view_team"]);

  if (hasAll) {
    where = "";
  } else if (hasTeam) {
    where = "WHERE (c.manager_user_id = $1 OR c.user_id = $1)";
    values.push(actorUserId);
  } else {
    where = "WHERE c.user_id = $1";
    values.push(actorUserId);
  }
  const res = await query(
    `
      SELECT
        c.*,
        COALESCE(u.full_name, '') AS user_name
      FROM attendance_corrections c
      JOIN users u ON u.id = c.user_id
      ${where}
      ORDER BY c.created_at DESC
    `,
    values,
  );
  return res.rows;
}

export async function decideCorrectionRequest(input: {
  id: number;
  decision: "approved" | "rejected";
  decisionNote?: string | null;
  decidedByUserId: number;
}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updatedRes = await client.query(
      `
        UPDATE attendance_corrections
        SET
          status = $2,
          decision_note = $3,
          decided_by_user_id = $4,
          decided_at = NOW(),
          updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
        RETURNING user_id, attendance_date::text AS attendance_date, requested_check_in, requested_check_out
      `,
      [input.id, input.decision, input.decisionNote || null, input.decidedByUserId],
    );
    if (!updatedRes.rowCount) {
      await client.query("ROLLBACK");
      const err = new Error("Correction request is already decided.");
      (err as Error & { code?: string }).code = "CORRECTION_ALREADY_DECIDED";
      throw err;
    }
    if (input.decision === "approved" && updatedRes.rows[0]) {
      const row = updatedRes.rows[0] as {
        user_id: number;
        attendance_date: string;
        requested_check_in: string | null;
        requested_check_out: string | null;
      };
      const checkInMs = row.requested_check_in ? new Date(row.requested_check_in).getTime() : NaN;
      const checkOutMs = row.requested_check_out ? new Date(row.requested_check_out).getTime() : NaN;
      const totalMinutes =
        Number.isFinite(checkInMs) && Number.isFinite(checkOutMs) && checkOutMs > checkInMs
          ? Math.round((checkOutMs - checkInMs) / 60000)
          : 0;
      await client.query(
        `
          INSERT INTO attendance_records (
            user_id, attendance_date, status, first_check_in_at, last_check_out_at, total_minutes, source, admin_note, created_at, updated_at
          )
          VALUES ($1, $2::date, 'present', $3::timestamptz, $4::timestamptz, $5, 'admin', $6, NOW(), NOW())
          ON CONFLICT (user_id, attendance_date) DO UPDATE SET
            status = 'present',
            first_check_in_at = COALESCE(EXCLUDED.first_check_in_at, attendance_records.first_check_in_at),
            last_check_out_at = COALESCE(EXCLUDED.last_check_out_at, attendance_records.last_check_out_at),
            total_minutes = CASE WHEN EXCLUDED.total_minutes > 0 THEN EXCLUDED.total_minutes ELSE attendance_records.total_minutes END,
            source = 'admin',
            admin_note = COALESCE(EXCLUDED.admin_note, attendance_records.admin_note),
            updated_at = NOW()
        `,
        [
          row.user_id,
          row.attendance_date,
          row.requested_check_in || null,
          row.requested_check_out || null,
          totalMinutes,
          input.decisionNote || "Approved attendance correction",
        ],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await writeAuditLog({
    actorUserId: input.decidedByUserId,
    action: "hrms.attendance_correction.decided",
    metadata: { correction_id: input.id, decision: input.decision },
  });
}
