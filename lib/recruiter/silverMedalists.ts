import { query } from "@/lib/db";

export type SilverMedalist = {
  candidate_id: number;
  full_name: string;
  last_job_id: number;
  last_job_title: string;
  last_reason: string;
  score_hint: number;
  updated_at: string;
};

const NON_SKILL_REJECTION_PATTERN =
  "(position.?filled|role.?filled|filled|budget|freeze|hold|timing|timeline|duplicate|internal|withdrawn|declined|location|salary|headcount|closed)";

/**
 * Surfaces strong past interviewees ("Silver Medalists") who exited earlier pipelines
 * for non-skill reasons (e.g., position filled, budget freeze, timing) so recruiters
 * can re-engage them for open roles.
 */
export async function findSilverMedalists(
  userId: number,
  options: { hasTeamTable?: boolean; limit?: number } = {}
): Promise<SilverMedalist[]> {
  const limit = Math.max(1, Math.min(20, options.limit ?? 8));
  const scopeClause = options.hasTeamTable
    ? `(j.created_by_user_id = $1 OR EXISTS (SELECT 1 FROM job_team jt WHERE jt.job_id = j.id AND jt.user_id = $1))`
    : `j.created_by_user_id = $1`;

  try {
    const res = await query(
      `SELECT DISTINCT ON (c.id)
         c.id AS candidate_id,
         c.full_name,
         j.id AS last_job_id,
         j.title AS last_job_title,
         COALESCE(de.reason_label, de.reason_code, a.interview_cancel_reason, 'Previously interviewed') AS last_reason,
         COALESCE(
           NULLIF(ROUND((SELECT AVG(sc.overall_rating) * 20 FROM interview_scorecards sc WHERE sc.application_id = a.id))::int, 0),
           NULLIF((SELECT MAX(m.match_score)::int FROM candidate_job_matches m WHERE m.candidate_id = c.id), 0),
           72
         ) AS score_hint,
         a.updated_at
       FROM applications a
       JOIN candidates c ON c.id = a.candidate_id
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN LATERAL (
         SELECT dr.code AS reason_code, dr.label AS reason_label
         FROM disposition_events d
         LEFT JOIN disposition_reasons dr ON dr.id = d.reason_id
         WHERE d.application_id = a.id
         ORDER BY d.created_at DESC
         LIMIT 1
       ) de ON TRUE
       WHERE ${scopeClause}
         AND a.stage IN ('Rejected', 'On Hold')
         AND COALESCE(a.interview_scheduled, FALSE) = TRUE
         AND NOT EXISTS (
           SELECT 1 FROM applications active
           WHERE active.candidate_id = c.id
             AND active.stage IN ('Applied', 'Screening', 'Interview', 'Selected')
         )
         AND (
           COALESCE(de.reason_code, '') ~* $2
           OR COALESCE(de.reason_label, '') ~* $2
           OR COALESCE(a.interview_cancel_reason, '') ~* $2
         )
       ORDER BY c.id, a.updated_at DESC
       LIMIT $3`,
      [userId, NON_SKILL_REJECTION_PATTERN, limit]
    );

    return (res.rows as Array<Record<string, unknown>>)
      .map((r) => ({
        candidate_id: Number(r.candidate_id),
        full_name: String(r.full_name || "Candidate"),
        last_job_id: Number(r.last_job_id),
        last_job_title: String(r.last_job_title || "Previous Role"),
        last_reason: String(r.last_reason || "Previously interviewed"),
        score_hint: Math.max(0, Math.min(100, Number(r.score_hint || 72))),
        updated_at: r.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
      }))
      .sort((a, b) => b.score_hint - a.score_hint);
  } catch {
    return [];
  }
}
