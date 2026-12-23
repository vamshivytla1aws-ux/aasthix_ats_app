import { pool, query } from "@/lib/db";
import { atsIsoDate } from "@/lib/timezones";
import { writeAuditLog } from "@/lib/auditLog";
import { createHrmsNotification } from "@/lib/hrms/notifications";

export type LeaveType = "sick" | "casual";
export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";

type LeavePolicy = {
  sick_accrual_monthly: number;
  casual_accrual_monthly: number;
  sick_carry_forward_cap: number;
  casual_carry_forward_cap: number;
};

function toIsoDate(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

function monthStart(value: Date | string) {
  const d = new Date(value);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

function monthsBetweenInclusive(fromMonthStart: Date, toMonthStart: Date) {
  let count = 0;
  let cursor = new Date(Date.UTC(fromMonthStart.getUTCFullYear(), fromMonthStart.getUTCMonth(), 1));
  while (cursor <= toMonthStart) {
    count += 1;
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  return count;
}

function isWeekend(date: Date) {
  const day = date.getUTCDay();
  return day === 0 || day === 6;
}

async function getPolicy(): Promise<LeavePolicy> {
  const res = await query(
    `SELECT sick_accrual_monthly, casual_accrual_monthly, sick_carry_forward_cap, casual_carry_forward_cap
     FROM leave_policies WHERE id = 1 LIMIT 1`,
    [],
  );
  const row = (res.rows[0] || {}) as Record<string, unknown>;
  const numOr = (val: unknown, fallback: number) =>
    val === null || val === undefined || val === "" || !Number.isFinite(Number(val)) ? fallback : Number(val);
  return {
    sick_accrual_monthly: numOr(row.sick_accrual_monthly, 1),
    casual_accrual_monthly: numOr(row.casual_accrual_monthly, 1),
    sick_carry_forward_cap: numOr(row.sick_carry_forward_cap, 12),
    casual_carry_forward_cap: numOr(row.casual_carry_forward_cap, 12),
  };
}

export async function listHolidays() {
  const res = await query(
    `SELECT id, holiday_date, holiday_name, location_scope, created_at
     FROM holiday_calendar ORDER BY holiday_date ASC, id ASC`,
    [],
  );
  return res.rows;
}

async function getHolidaySet(fromDate: string, toDate: string) {
  const res = await query(
    `SELECT holiday_date::text FROM holiday_calendar WHERE holiday_date BETWEEN $1::date AND $2::date`,
    [fromDate, toDate],
  );
  return new Set<string>(res.rows.map((row: any) => String(row.holiday_date).slice(0, 10)));
}

function countChargeableDays(fromDate: string, toDate: string, holidaySet: Set<string>) {
  const from = new Date(`${fromDate}T00:00:00.000Z`);
  const to = new Date(`${toDate}T00:00:00.000Z`);
  let total = 0;
  for (let cursor = new Date(from); cursor <= to; cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000)) {
    const key = cursor.toISOString().slice(0, 10);
    if (isWeekend(cursor)) continue;
    if (holidaySet.has(key)) continue;
    total += 1;
  }
  return total;
}

async function ensureBalanceRows(userId: number) {
  await query(
    `INSERT INTO employee_leave_balances (user_id, leave_type) VALUES ($1, 'sick') ON CONFLICT (user_id, leave_type) DO NOTHING`,
    [userId],
  );
  await query(
    `INSERT INTO employee_leave_balances (user_id, leave_type) VALUES ($1, 'casual') ON CONFLICT (user_id, leave_type) DO NOTHING`,
    [userId],
  );
}

export async function ensureAccrual(userId: number, asOfDate: string) {
  await ensureBalanceRows(userId);
  const policy = await getPolicy();
  const todayIso = atsIsoDate();
  const cappedDate = asOfDate > todayIso ? todayIso : asOfDate;
  const asOfMonth = monthStart(cappedDate);
  const balancesRes = await query(
    `SELECT id, leave_type, accrued_days, used_days, opening_days, last_accrual_month
     FROM employee_leave_balances
     WHERE user_id = $1
     ORDER BY leave_type ASC`,
    [userId],
  );

  for (const row of balancesRes.rows as any[]) {
    const leaveType = String(row.leave_type) as LeaveType;
    const accrualMonthly = leaveType === "sick" ? policy.sick_accrual_monthly : policy.casual_accrual_monthly;
    const cap = leaveType === "sick" ? policy.sick_carry_forward_cap : policy.casual_carry_forward_cap;
    const accruedDays = Number(row.accrued_days || 0);
    const openingDays = Number(row.opening_days || 0);
    const usedDays = Number(row.used_days || 0);
    const lastAccrualMonth = row.last_accrual_month
      ? monthStart(String(row.last_accrual_month))
      : monthStart(asOfMonth);
    const startAccrualFrom = row.last_accrual_month
      ? new Date(Date.UTC(lastAccrualMonth.getUTCFullYear(), lastAccrualMonth.getUTCMonth() + 1, 1))
      : asOfMonth;
    const monthsToAccrue = startAccrualFrom <= asOfMonth ? monthsBetweenInclusive(startAccrualFrom, asOfMonth) : 0;
    if (monthsToAccrue <= 0) continue;

    const currentRemaining = Math.max(0, openingDays + accruedDays - usedDays);
    const earned = monthsToAccrue * accrualMonthly;
    const allowableIncrease = Math.max(0, cap - currentRemaining);
    const nextAccrued = accruedDays + Math.min(earned, allowableIncrease);
    await query(
      `UPDATE employee_leave_balances
       SET accrued_days = $2, last_accrual_month = $3::date, updated_at = NOW()
       WHERE id = $1`,
      [Number(row.id), nextAccrued, toIsoDate(asOfMonth)],
    );
  }
}

export async function getManagerForUser(userId: number) {
  const mapRes = await query(
    `SELECT manager_user_id FROM employee_manager_map WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  return mapRes.rowCount ? Number(mapRes.rows[0].manager_user_id) : null;
}

export async function setManagerMapping(actorUserId: number, userId: number, managerUserId: number) {
  if (userId === managerUserId) throw new Error("An employee cannot be their own reporting manager.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const mgr = await client.query("SELECT id, COALESCE(is_active, TRUE) AS is_active, COALESCE(employment_status, 'active') AS employment_status FROM users WHERE id = $1 LIMIT 1", [managerUserId]);
    if (!mgr.rowCount || !mgr.rows[0].is_active || mgr.rows[0].employment_status !== "active") {
      throw new Error("Selected reporting manager must be an active employee.");
    }
    const seen = new Set<number>([userId]);
    let cursor: number | null = managerUserId;
    for (let hop = 0; hop < 50 && cursor != null; hop++) {
      if (seen.has(cursor)) throw new Error("Reporting manager assignment would create a cycle.");
      seen.add(cursor);
      const up: { rows: Array<{ reporting_manager_user_id: number | string | null }> } = await client.query("SELECT reporting_manager_user_id FROM users WHERE id = $1 LIMIT 1", [cursor]);
      const next: number | string | null | undefined = up.rows[0]?.reporting_manager_user_id;
      cursor = next ? Number(next) : null;
    }
    await client.query(
      `INSERT INTO employee_manager_map (user_id, manager_user_id, updated_by_user_id, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id)
       DO UPDATE SET manager_user_id = EXCLUDED.manager_user_id, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()`,
      [userId, managerUserId, actorUserId],
    );
    await client.query(`UPDATE users SET reporting_manager_user_id = $2 WHERE id = $1`, [userId, managerUserId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await writeAuditLog({ actorUserId, action: "hrms.leave.manager_map.updated", metadata: { user_id: userId, manager_user_id: managerUserId } });
}

export async function getLeaveDashboard(userId: number) {
  await ensureAccrual(userId, toIsoDate(new Date()));
  const balancesRes = await query(
    `SELECT leave_type, opening_days, accrued_days, used_days,
            GREATEST(0, opening_days + accrued_days - used_days) AS remaining_days
     FROM employee_leave_balances
     WHERE user_id = $1
     ORDER BY leave_type ASC`,
    [userId],
  );
  const requestsRes = await query(
    `SELECT id, leave_type, from_date, to_date, total_days, paid_days, lop_days, reason, status, decision_note, created_at, updated_at
     FROM leave_requests
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 50`,
    [userId],
  );
  const holidays = await listHolidays();
  return {
    balances: balancesRes.rows,
    requests: requestsRes.rows,
    holidays,
  };
}

export async function listLeaveRequests(userId: number, role: string, canApproveAll = false) {
  if (canApproveAll || role === "admin" || role === "coordinator") {
    const res = await query(
      `SELECT r.*, u.full_name AS user_name, u.email AS user_email, mu.full_name AS manager_name
       FROM leave_requests r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN users mu ON mu.id = r.manager_user_id
       ORDER BY r.created_at DESC`,
      [],
    );
    return res.rows;
  }
  const managerRes = await query(
    `SELECT r.*, u.full_name AS user_name, u.email AS user_email, mu.full_name AS manager_name
     FROM leave_requests r
     JOIN users u ON u.id = r.user_id
     LEFT JOIN users mu ON mu.id = r.manager_user_id
     WHERE r.user_id = $1 OR r.manager_user_id = $1
     ORDER BY r.created_at DESC`,
    [userId],
  );
  return managerRes.rows;
}

export async function createLeaveRequest(input: {
  userId: number;
  leaveType: LeaveType;
  fromDate: string;
  toDate: string;
  reason?: string | null;
}) {
  if (!["sick", "casual"].includes(input.leaveType)) {
    throw new Error("Leave type must be sick or casual.");
  }
  const isValidIso = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const dt = new Date(`${d}T00:00:00.000Z`);
    return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === d;
  };
  if (!isValidIso(input.fromDate) || !isValidIso(input.toDate)) throw new Error("Enter valid calendar dates (YYYY-MM-DD).");
  if (input.toDate < input.fromDate) throw new Error("To date must be on or after from date.");

  await ensureAccrual(input.userId, atsIsoDate());
  const managerUserId = await getManagerForUser(input.userId);
  const holidaySet = await getHolidaySet(input.fromDate, input.toDate);
  const totalDays = countChargeableDays(input.fromDate, input.toDate, holidaySet);
  if (totalDays <= 0) {
    throw new Error("No working days in the selected leave range (weekends/holidays excluded).");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(127934525, $1::int)", [input.userId]);
    const overlapRes = await client.query(
      `SELECT id FROM leave_requests
       WHERE user_id = $1
         AND status IN ('pending', 'approved')
         AND from_date <= $3::date
         AND to_date >= $2::date
       LIMIT 1`,
      [input.userId, input.fromDate, input.toDate],
    );
    if (overlapRes.rowCount) {
      throw new Error("You already have a pending or approved leave request overlapping these dates.");
    }

    const balanceRes = await client.query(
      `SELECT opening_days, accrued_days, used_days
       FROM employee_leave_balances WHERE user_id = $1 AND leave_type = $2 LIMIT 1`,
      [input.userId, input.leaveType],
    );
    const row = (balanceRes.rows[0] || {}) as any;
    const remaining = Math.max(0, Number(row.opening_days || 0) + Number(row.accrued_days || 0) - Number(row.used_days || 0));
    const paidDays = Math.min(totalDays, remaining);
    const lopDays = Math.max(0, totalDays - paidDays);

    const ins = await client.query(
      `INSERT INTO leave_requests
        (user_id, manager_user_id, leave_type, from_date, to_date, total_days, paid_days, lop_days, reason, status, created_at, updated_at)
       VALUES
        ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, 'pending', NOW(), NOW())
       RETURNING *`,
      [input.userId, managerUserId, input.leaveType, input.fromDate, input.toDate, totalDays, paidDays, lopDays, input.reason || null],
    );
    await client.query("COMMIT");
    return ins.rows[0];
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function decideLeaveRequest(input: {
  actorUserId: number;
  actorRole: string;
  requestId: number;
  canApproveAll?: boolean;
  decision: "approved" | "rejected";
  note?: string | null;
}) {
  const reqRes = await query(`SELECT * FROM leave_requests WHERE id = $1 LIMIT 1`, [input.requestId]);
  if (reqRes.rowCount === 0) throw new Error("Leave request not found.");
  const request = reqRes.rows[0] as any;
  if (request.status !== "pending") throw new Error("Leave request already decided.");

  if (Number(request.user_id) === input.actorUserId) {
    throw new Error("You cannot approve or reject your own leave request.");
  }
  const actorCanApprove =
    input.canApproveAll === true ||
    (input.canApproveAll === undefined && (input.actorRole === "admin" || input.actorRole === "workspace_owner")) ||
    Number(request.manager_user_id || 0) === input.actorUserId;
  if (!actorCanApprove) throw new Error("You can only approve your mapped team requests.");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const lockedRes = await client.query(
      `SELECT * FROM leave_requests WHERE id = $1 AND status = 'pending' FOR UPDATE`,
      [input.requestId],
    );
    if (!lockedRes.rowCount) {
      await client.query("ROLLBACK");
      throw new Error("Leave request already decided.");
    }
    const lockedReq = lockedRes.rows[0] as any;
    let paidDays = Number(lockedReq.paid_days || 0);
    let lopDays = Number(lockedReq.lop_days || 0);

    if (input.decision === "approved") {
      await client.query(
        `INSERT INTO employee_leave_balances (user_id, leave_type) VALUES ($1, $2) ON CONFLICT (user_id, leave_type) DO NOTHING`,
        [lockedReq.user_id, lockedReq.leave_type],
      );
      const balRes = await client.query(
        `SELECT opening_days, accrued_days, used_days
         FROM employee_leave_balances
         WHERE user_id = $1 AND leave_type = $2
         FOR UPDATE`,
        [lockedReq.user_id, lockedReq.leave_type],
      );
      const bal = (balRes.rows[0] || {}) as any;
      const remaining = Math.max(0, Number(bal.opening_days || 0) + Number(bal.accrued_days || 0) - Number(bal.used_days || 0));
      const totalDays = Number(lockedReq.total_days || 0);
      paidDays = Math.min(totalDays, remaining);
      lopDays = Math.max(0, totalDays - paidDays);
    }

    const updatedRes = await client.query(
      `UPDATE leave_requests
       SET status = $2, decision_note = $3, decided_by_user_id = $4, paid_days = $5, lop_days = $6, decided_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND status = 'pending'
       RETURNING *`,
      [input.requestId, input.decision, input.note || null, input.actorUserId, paidDays, lopDays],
    );
    if (!updatedRes.rowCount) {
      await client.query("ROLLBACK");
      throw new Error("Leave request already decided.");
    }
    if (input.decision === "approved" && paidDays > 0) {
      await client.query(
        `UPDATE employee_leave_balances
         SET used_days = used_days + $3, updated_at = NOW()
         WHERE user_id = $1 AND leave_type = $2`,
        [lockedReq.user_id, lockedReq.leave_type, paidDays],
      );
    }
    await client.query("COMMIT");
    const decided = updatedRes.rows[0] as any;
    await writeAuditLog({ actorUserId: input.actorUserId, action: `hrms.leave.${input.decision}`, metadata: { request_id: input.requestId, employee_id: Number(decided.user_id), paid_days: paidDays, lop_days: lopDays } });
    await createHrmsNotification({ userId: Number(decided.user_id), category: "leave", title: `Leave ${input.decision}`, body: `Your ${decided.leave_type} leave request (${String(decided.from_date).slice(0, 10)} to ${String(decided.to_date).slice(0, 10)}) was ${input.decision}.`, href: "/leave" });
    return decided;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function getLeavePolicies() {
  const policy = await getPolicy();
  return policy;
}

export async function updateLeavePolicies(actorUserId: number, input: Partial<LeavePolicy>) {
  const current = await getPolicy();
  const next: LeavePolicy = {
    sick_accrual_monthly: input.sick_accrual_monthly == null ? current.sick_accrual_monthly : Number(input.sick_accrual_monthly),
    casual_accrual_monthly: input.casual_accrual_monthly == null ? current.casual_accrual_monthly : Number(input.casual_accrual_monthly),
    sick_carry_forward_cap: input.sick_carry_forward_cap == null ? current.sick_carry_forward_cap : Number(input.sick_carry_forward_cap),
    casual_carry_forward_cap: input.casual_carry_forward_cap == null ? current.casual_carry_forward_cap : Number(input.casual_carry_forward_cap),
  };
  for (const [k, v] of Object.entries(next)) {
    if (!Number.isFinite(v) || v < 0 || v > 365) throw new Error(`Invalid leave policy value for ${k}.`);
  }
  await query(
    `UPDATE leave_policies
     SET sick_accrual_monthly = $2, casual_accrual_monthly = $3, sick_carry_forward_cap = $4, casual_carry_forward_cap = $5, updated_by_user_id = $6, updated_at = NOW()
     WHERE id = 1`,
    [1, next.sick_accrual_monthly, next.casual_accrual_monthly, next.sick_carry_forward_cap, next.casual_carry_forward_cap, actorUserId],
  );
  return next;
}

export async function cancelLeaveRequest(input: {
  actorUserId: number;
  requestId: number;
  note?: string | null;
}) {
  const todayIso = atsIsoDate();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const lockedRes = await client.query(
      `SELECT id, user_id, leave_type, paid_days, status, from_date::text AS from_date_str
       FROM leave_requests
       WHERE id = $1
       FOR UPDATE`,
      [input.requestId],
    );
    if (!lockedRes.rowCount) {
      await client.query("ROLLBACK");
      throw new Error("Leave request not found.");
    }
    const lockedReq = lockedRes.rows[0] as any;
    if (Number(lockedReq.user_id) !== input.actorUserId) {
      await client.query("ROLLBACK");
      throw new Error("You can only cancel your own leave requests.");
    }
    const status = String(lockedReq.status || "");
    const fromDateStr = String(lockedReq.from_date_str || "").slice(0, 10);
    if (status !== "pending" && !(status === "approved" && fromDateStr > todayIso)) {
      await client.query("ROLLBACK");
      throw new Error("Only pending requests or future approved leave can be cancelled.");
    }

    const updatedRes = await client.query(
      `UPDATE leave_requests
       SET status = 'cancelled', decision_note = COALESCE($2, decision_note), updated_at = NOW()
       WHERE id = $1 AND status IN ('pending', 'approved')
       RETURNING *`,
      [input.requestId, input.note?.trim() || "Cancelled by employee",],
    );
    if (!updatedRes.rowCount) {
      await client.query("ROLLBACK");
      throw new Error("Leave request could not be cancelled.");
    }

    if (status === "approved") {
      const dt = new Date(`${fromDateStr}T00:00:00.000Z`);
      const pr = await client.query(`SELECT status FROM payroll_runs WHERE month = $1 AND year = $2 LIMIT 1`, [dt.getUTCMonth() + 1, dt.getUTCFullYear()]);
      const prStatus = String(pr.rows[0]?.status || "");
      if (prStatus === "approved" || prStatus === "locked") {
        await client.query("ROLLBACK");
        throw new Error("Cannot cancel approved leave inside an approved or locked payroll month.");
      }
    }
    const paidDays = Number(lockedReq.paid_days || 0);
    if (status === "approved" && paidDays > 0) {
      await client.query(
        `UPDATE employee_leave_balances
         SET used_days = GREATEST(0, used_days - $3), updated_at = NOW()
         WHERE user_id = $1 AND leave_type = $2`,
        [lockedReq.user_id, lockedReq.leave_type, paidDays],
      );
    }

    await client.query("COMMIT");
    return updatedRes.rows[0];
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function addHoliday(actorUserId: number, holidayDate: string, holidayName: string, locationScope?: string | null) {
  if (!holidayDate || !holidayName?.trim()) throw new Error("Holiday date and name are required.");
  const res = await query(
    `INSERT INTO holiday_calendar (holiday_date, holiday_name, location_scope, created_by_user_id, created_at, updated_at)
     VALUES ($1::date, $2, $3, $4, NOW(), NOW())
     ON CONFLICT (holiday_date)
     DO UPDATE SET holiday_name = EXCLUDED.holiday_name, location_scope = EXCLUDED.location_scope, updated_at = NOW()
     RETURNING *`,
    [holidayDate, holidayName.trim(), locationScope || null, actorUserId],
  );
  return res.rows[0];
}

export async function deleteHoliday(holidayId: number) {
  const res = await query(
    `DELETE FROM holiday_calendar WHERE id = $1 RETURNING id, holiday_date, holiday_name`,
    [holidayId],
  );
  return res.rows[0] || null;
}

export async function getMonthlyApprovedLopDays(userId: number, year: number, month: number) {
  const monthStartIso = new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);
  const monthEndIso = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const res = await query(
    `SELECT from_date::text AS from_date, to_date::text AS to_date, total_days, lop_days
     FROM leave_requests
     WHERE user_id = $1
       AND status = 'approved'
       AND lop_days > 0
       AND from_date <= $3::date
       AND to_date >= $2::date`,
    [userId, monthStartIso, monthEndIso],
  );
  if (!res.rows.length) return 0;
  const holidaySet = await getHolidaySet(monthStartIso, monthEndIso);
  let totalLop = 0;
  for (const row of res.rows as Array<{ from_date: string; to_date: string; total_days: number; lop_days: number }>) {
    const reqFrom = String(row.from_date).slice(0, 10);
    const reqTo = String(row.to_date).slice(0, 10);
    const lop = Number(row.lop_days || 0);
    if (reqFrom >= monthStartIso && reqTo <= monthEndIso) {
      totalLop += lop;
      continue;
    }
    const overlapFrom = reqFrom > monthStartIso ? reqFrom : monthStartIso;
    const overlapTo = reqTo < monthEndIso ? reqTo : monthEndIso;
    const overlapDays = countChargeableDays(overlapFrom, overlapTo, holidaySet);
    const reqTotal = Math.max(1, Number(row.total_days || overlapDays || 1));
    totalLop += Math.min(lop, (lop * overlapDays) / reqTotal);
  }
  return Math.round(totalLop * 100) / 100;
}
