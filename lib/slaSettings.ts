import { z } from "zod";
import { query } from "@/lib/db";

export const slaSettingsSchema = z.object({
  stale_in_stage_days: z.coerce.number().int().min(1).max(180),
  interview_overdue_hours: z.coerce.number().int().min(1).max(168),
});

export type SlaSettings = z.infer<typeof slaSettingsSchema> & {
  updated_at: string | null;
  source: "database" | "default";
};

export function defaultSlaSettings(): SlaSettings {
  return {
    stale_in_stage_days: 7,
    interview_overdue_hours: 2,
    updated_at: null,
    source: "default",
  };
}

export async function getSlaSettings(): Promise<SlaSettings> {
  try {
    const res = await query(
      `SELECT stale_in_stage_days, interview_overdue_hours, updated_at
       FROM sla_settings
       WHERE id = 1
       LIMIT 1`,
      [],
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (!row) return defaultSlaSettings();
    return {
      stale_in_stage_days: Math.max(1, Number(row.stale_in_stage_days ?? 7)),
      interview_overdue_hours: Math.max(1, Number(row.interview_overdue_hours ?? 2)),
      updated_at: row.updated_at ? new Date(String(row.updated_at)).toISOString() : null,
      source: "database",
    };
  } catch (err: any) {
    if (err?.code === "42P01") return defaultSlaSettings();
    throw err;
  }
}

export async function updateSlaSettings(
  input: z.infer<typeof slaSettingsSchema>,
  actorUserId: number,
): Promise<SlaSettings> {
  const res = await query(
    `INSERT INTO sla_settings (id, stale_in_stage_days, interview_overdue_hours, updated_by_user_id, updated_at)
     VALUES (1, $1, $2, $3, NOW())
     ON CONFLICT (id) DO UPDATE SET
       stale_in_stage_days = EXCLUDED.stale_in_stage_days,
       interview_overdue_hours = EXCLUDED.interview_overdue_hours,
       updated_by_user_id = EXCLUDED.updated_by_user_id,
       updated_at = NOW()
     RETURNING stale_in_stage_days, interview_overdue_hours, updated_at`,
    [input.stale_in_stage_days, input.interview_overdue_hours, actorUserId],
  );
  const row = res.rows[0] as Record<string, unknown>;
  return {
    stale_in_stage_days: Number(row.stale_in_stage_days),
    interview_overdue_hours: Number(row.interview_overdue_hours),
    updated_at: row.updated_at ? new Date(String(row.updated_at)).toISOString() : null,
    source: "database",
  };
}
