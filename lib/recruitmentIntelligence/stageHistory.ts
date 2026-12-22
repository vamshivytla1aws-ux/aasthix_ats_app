import { query } from "@/lib/db";

export async function recordStageTransition(input: {
  applicationId: number;
  fromStage: string | null | undefined;
  toStage: string | null | undefined;
  changedByUserId: number | null | undefined;
  source?: string;
}): Promise<void> {
  const toStage = input.toStage?.trim();
  const fromStage = input.fromStage?.trim() || null;
  if (!toStage || !Number.isFinite(input.applicationId) || input.applicationId <= 0) return;
  if (fromStage && fromStage === toStage) return;
  try {
    await query(
      `INSERT INTO application_stage_history (application_id, from_stage, to_stage, changed_by_user_id, source)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        input.applicationId,
        fromStage,
        toStage,
        input.changedByUserId && Number.isFinite(input.changedByUserId) ? input.changedByUserId : null,
        (input.source || "api").slice(0, 60),
      ]
    );
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== "42P01") {
      console.warn("recordStageTransition failed", error instanceof Error ? error.message : "unknown");
    }
  }
}
