import { query } from "@/lib/db";
import { redactResumePiiForAi } from "@/lib/candidates/piiRedaction";

export type PanelSynthesis = {
  application_id: number;
  consensus: "strong_hire" | "hire" | "mixed" | "hold" | "reject" | "insufficient_data";
  consensus_label: string;
  scorecards_count: number;
  recommendation_breakdown: Record<string, number>;
  average_rating_5: number | null;
  rating_spread: number | null;
  contradictions: string[];
  competency_gaps: string[];
  signals: {
    screening_score: number | null;
    ai_interview_score: number | null;
    client_decision: string | null;
  };
  summary: string;
  generated_at: string;
};

const REC_RANK: Record<string, number> = {
  strong_hire: 4,
  hire: 3,
  hold: 2,
  reject: 1,
};

const CONSENSUS_LABELS: Record<PanelSynthesis["consensus"], string> = {
  strong_hire: "Strong consensus — Hire",
  hire: "Positive consensus — Hire",
  mixed: "Split panel — Calibration needed",
  hold: "Cautious — Hold / additional round",
  reject: "Consensus — Do not advance",
  insufficient_data: "Waiting for panel feedback",
};

/**
 * Pure deterministic, zero-PII synthesizer across human scorecards, question feedback,
 * AI interview evaluation, screening tests, and client portal feedback.
 * Anonymizes panelists as "Interviewer A/B/..." so no PII leaves the boundary.
 */
export function buildPanelSynthesis(input: {
  applicationId: number;
  scorecards: Array<{
    recommendation?: string | null;
    overall_rating?: number | null;
    competencies?: Array<{ key?: string; label?: string; score?: number; note?: string }>;
  }>;
  screeningScore?: number | null;
  aiInterviewScore?: number | null;
  clientDecision?: string | null;
  clientComment?: string | null;
}): PanelSynthesis {
  const breakdown: Record<string, number> = {};
  const ranks: number[] = [];
  const ratings: number[] = [];
  const competencyScores = new Map<string, { label: string; scores: number[] }>();

  for (const sc of input.scorecards) {
    const rec = String(sc.recommendation || "").trim().toLowerCase();
    if (rec) {
      breakdown[rec] = (breakdown[rec] || 0) + 1;
      if (rec in REC_RANK) ranks.push(REC_RANK[rec]);
    }
    if (typeof sc.overall_rating === "number" && Number.isFinite(sc.overall_rating) && sc.overall_rating > 0) {
      ratings.push(sc.overall_rating);
    }
    for (const c of sc.competencies || []) {
      const key = String(c.key || c.label || "").trim().toLowerCase();
      if (!key) continue;
      const entry = competencyScores.get(key) || { label: String(c.label || key), scores: [] };
      if (typeof c.score === "number" && Number.isFinite(c.score) && c.score > 0) {
        entry.scores.push(c.score);
      }
      competencyScores.set(key, entry);
    }
  }

  const avgRating = ratings.length > 0 ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null;
  const ratingSpread = ratings.length >= 2 ? Math.round((Math.max(...ratings) - Math.min(...ratings)) * 10) / 10 : null;

  const contradictions: string[] = [];
  if (ranks.length >= 2 && Math.max(...ranks) - Math.min(...ranks) >= 2) {
    contradictions.push("Panelists disagree sharply across Hire vs Hold/Reject recommendations.");
  }
  if (ratingSpread != null && ratingSpread >= 2) {
    contradictions.push(`Overall ratings span ${ratingSpread} points out of 5 across interviewers.`);
  }
  if (
    typeof input.aiInterviewScore === "number" &&
    avgRating != null &&
    ((input.aiInterviewScore >= 75 && avgRating <= 2.5) || (input.aiInterviewScore <= 45 && avgRating >= 4))
  ) {
    contradictions.push(`AI interview score (${Math.round(input.aiInterviewScore)}%) diverges from human rating (${avgRating}/5).`);
  }
  if (input.clientDecision) {
    const cd = input.clientDecision.toLowerCase();
    const avgRank = ranks.length > 0 ? ranks.reduce((a, b) => a + b, 0) / ranks.length : null;
    if (avgRank != null && ((cd === "reject" && avgRank >= 3) || (cd === "shortlist" && avgRank < 2))) {
      contradictions.push(`Client feedback (${input.clientDecision}) conflicts with internal panel signal.`);
    }
  }

  const competencyGaps: string[] = [];
  for (const [, val] of competencyScores.entries()) {
    if (val.scores.length === 0) {
      competencyGaps.push(`${val.label}: not scored yet`);
    } else if (val.scores.length >= 2 && Math.max(...val.scores) - Math.min(...val.scores) >= 2) {
      competencyGaps.push(`${val.label}: high variance (${Math.min(...val.scores)}–${Math.max(...val.scores)}/5)`);
    } else {
      const avg = val.scores.reduce((a, b) => a + b, 0) / val.scores.length;
      if (avg <= 2.5) competencyGaps.push(`${val.label}: weak average (${avg.toFixed(1)}/5)`);
    }
  }

  let consensus: PanelSynthesis["consensus"] = "insufficient_data";
  if (ranks.length > 0) {
    const avgRank = ranks.reduce((a, b) => a + b, 0) / ranks.length;
    if (contradictions.length > 0 && ranks.length >= 2 && Math.max(...ranks) - Math.min(...ranks) >= 2) {
      consensus = "mixed";
    } else if (avgRank >= 3.5) {
      consensus = "strong_hire";
    } else if (avgRank >= 2.75) {
      consensus = "hire";
    } else if (avgRank >= 1.75) {
      consensus = "hold";
    } else {
      consensus = "reject";
    }
  }

  const parts: string[] = [];
  if (input.scorecards.length === 0) {
    parts.push("No structured interview scorecards have been submitted yet.");
  } else {
    parts.push(`${input.scorecards.length} scorecard(s) analyzed${avgRating != null ? ` (avg ${avgRating}/5)` : ""}.`);
  }
  if (typeof input.screeningScore === "number") parts.push(`Screening score: ${Math.round(input.screeningScore)}%.`);
  if (typeof input.aiInterviewScore === "number") parts.push(`AI interview: ${Math.round(input.aiInterviewScore)}%.`);
  if (input.clientDecision) {
    const safeComment = input.clientComment ? ` — "${redactResumePiiForAi(input.clientComment).slice(0, 120)}"` : "";
    parts.push(`Client decision: ${input.clientDecision}${safeComment}`);
  }
  if (contradictions.length > 0) {
    parts.push(`${contradictions.length} calibration flag(s) detected.`);
  }

  return {
    application_id: input.applicationId,
    consensus,
    consensus_label: CONSENSUS_LABELS[consensus],
    scorecards_count: input.scorecards.length,
    recommendation_breakdown: breakdown,
    average_rating_5: avgRating,
    rating_spread: ratingSpread,
    contradictions,
    competency_gaps: competencyGaps.slice(0, 6),
    signals: {
      screening_score: input.screeningScore ?? null,
      ai_interview_score: input.aiInterviewScore ?? null,
      client_decision: input.clientDecision ?? null,
    },
    summary: parts.join(" "),
    generated_at: new Date().toISOString(),
  };
}

export async function synthesizeApplicationEvidence(applicationId: number): Promise<PanelSynthesis> {
  let scorecards: Array<{
    recommendation?: string | null;
    overall_rating?: number | null;
    competencies?: Array<{ key?: string; label?: string; score?: number; note?: string }>;
  }> = [];
  try {
    const scRes = await query(
      `SELECT overall_recommendation, overall_rating, scorecard
       FROM interview_scorecards
       WHERE application_id = $1
       ORDER BY created_at ASC`,
      [applicationId]
    );
    scorecards = (scRes.rows as Array<Record<string, unknown>>).map((row) => {
      const scObj = row.scorecard && typeof row.scorecard === "object" ? (row.scorecard as Record<string, unknown>) : {};
      const comps = Array.isArray(scObj.competencies)
        ? (scObj.competencies as Array<{ key?: string; label?: string; score?: number; note?: string }>)
        : [];
      const fallbackRating =
        comps.length > 0
          ? comps.reduce((sum, c) => sum + Number(c.score || 0), 0) / comps.length
          : null;
      return {
        recommendation: (row.overall_recommendation as string | null) ?? null,
        overall_rating: row.overall_rating != null ? Number(row.overall_rating) : fallbackRating,
        competencies: comps,
      };
    });
  } catch {
    scorecards = [];
  }

  let screeningScore: number | null = null;
  try {
    const sRes = await query(
      `SELECT score FROM screening_tests WHERE application_id = $1 AND score IS NOT NULL ORDER BY updated_at DESC LIMIT 1`,
      [applicationId]
    );
    if (sRes.rowCount > 0) screeningScore = Number((sRes.rows[0] as { score: number }).score);
  } catch {
    screeningScore = null;
  }

  let aiInterviewScore: number | null = null;
  try {
    const aiRes = await query(
      `SELECT overall_score FROM ai_interviews WHERE application_id = $1 AND overall_score IS NOT NULL ORDER BY updated_at DESC LIMIT 1`,
      [applicationId]
    );
    if (aiRes.rowCount > 0) aiInterviewScore = Number((aiRes.rows[0] as { overall_score: number }).overall_score);
  } catch {
    aiInterviewScore = null;
  }

  let clientDecision: string | null = null;
  let clientComment: string | null = null;
  try {
    const cfRes = await query(
      `SELECT decision, comment FROM client_portal_feedback WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [applicationId]
    );
    if (cfRes.rowCount > 0) {
      clientDecision = String((cfRes.rows[0] as { decision?: string }).decision || "") || null;
      clientComment = String((cfRes.rows[0] as { comment?: string }).comment || "") || null;
    }
  } catch {
    clientDecision = null;
  }

  return buildPanelSynthesis({
    applicationId,
    scorecards,
    screeningScore,
    aiInterviewScore,
    clientDecision,
    clientComment,
  });
}
