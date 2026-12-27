import { query } from "@/lib/db";

export type RebalanceSuggestion = {
  from_user_id: number;
  from_name: string;
  leave_status: string;
  leave_end_date: string | null;
  urgent_interviews: number;
  active_load: number;
  suggested_to_user_id: number | null;
  suggested_to_name: string | null;
  suggested_to_load: number | null;
  reason: string;
};

/**
 * Deterministic leave-aware load rebalancer:
 * detects active recruiters who are currently on approved leave while still holding
 * scheduled interviews or active pipeline load, and suggests the lowest-load available peer.
 */
export function computeRebalanceSuggestions(
  recruiters: Array<{ user_id: number; full_name: string; active_load: number; urgent_interviews: number }>,
  onLeave: Map<number, { status: string; end_date: string | null }>
): RebalanceSuggestion[] {
  const available = recruiters
    .filter((r) => !onLeave.has(r.user_id))
    .sort((a, b) => a.active_load - b.active_load);

  const suggestions: RebalanceSuggestion[] = [];
  for (const rec of recruiters) {
    const leave = onLeave.get(rec.user_id);
    if (!leave) continue;
    if (rec.urgent_interviews === 0 && rec.active_load === 0) continue;

    const target = available[0] ?? null;
    suggestions.push({
      from_user_id: rec.user_id,
      from_name: rec.full_name,
      leave_status: leave.status,
      leave_end_date: leave.end_date,
      urgent_interviews: rec.urgent_interviews,
      active_load: rec.active_load,
      suggested_to_user_id: target ? target.user_id : null,
      suggested_to_name: target ? target.full_name : null,
      suggested_to_load: target ? target.active_load : null,
      reason:
        rec.urgent_interviews > 0
          ? `${rec.urgent_interviews} scheduled interview(s) fall while on approved leave.`
          : `${rec.active_load} active application(s) assigned while on approved leave.`,
    });
  }
  return suggestions;
}

export async function findLeaveRebalanceSuggestions(
  recruiters: Array<{ user_id: number; email: string; full_name: string; total_applications: number; interviews_this_week: number }>
): Promise<RebalanceSuggestion[]> {
  if (recruiters.length === 0) return [];
  const ids = recruiters.map((r) => Number(r.user_id)).filter((n) => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return [];

  const onLeave = new Map<number, { status: string; end_date: string | null }>();
  try {
    const res = await query(
      `SELECT user_id, status, end_date
       FROM leave_requests
       WHERE user_id = ANY($1::bigint[])
         AND LOWER(status) = 'approved'
         AND (NOW() AT TIME ZONE 'Asia/Kolkata')::date BETWEEN start_date AND end_date`,
      [ids]
    );
    for (const row of res.rows as Array<{ user_id: number; status: string; end_date: string | null }>) {
      onLeave.set(Number(row.user_id), {
        status: String(row.status || "approved"),
        end_date: row.end_date ? String(row.end_date).slice(0, 10) : null,
      });
    }
  } catch {
    return [];
  }

  return computeRebalanceSuggestions(
    recruiters.map((r) => ({
      user_id: Number(r.user_id),
      full_name: r.full_name || r.email,
      active_load: Number(r.total_applications || 0),
      urgent_interviews: Number(r.interviews_this_week || 0),
    })),
    onLeave
  );
}
