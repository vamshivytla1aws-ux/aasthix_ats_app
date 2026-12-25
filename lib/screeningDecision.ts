/** Pure decision helper — tested without DB / OpenAI. */
export const SCREENING_PASS_THRESHOLD = 70;

export function nextStageFromScreeningScore(score: number): "Interview" | "Screening Failed" {
  return score >= SCREENING_PASS_THRESHOLD ? "Interview" : "Screening Failed";
}
