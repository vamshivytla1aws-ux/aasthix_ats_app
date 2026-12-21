import { z } from "zod";
import { query } from "@/lib/db";
import { aiInterviewConfig } from "@/lib/aiInterviews/config";

export const aiInterviewSettingsSchema = z.object({
  default_interview_mode: z.enum(["ADAPTIVE", "FIXED"]),
  default_duration_minutes: z.coerce.number().int().min(5).max(180),
  default_question_count: z.coerce.number().int().min(1).max(20),
  tab_switch_warning_limit: z.coerce.number().int().min(1).max(50),
  look_away_warning_limit: z.coerce.number().int().min(1).max(50),
  video_retention_count: z.coerce.number().int().min(0).max(100),
  adaptive_coverage: z.string().trim().min(1).max(240),
  difficulty_progression: z.string().trim().min(1).max(240),
});

export type AiInterviewSettings = z.infer<typeof aiInterviewSettingsSchema> & {
  updated_at: string | null;
  source: "database" | "default";
};

export function defaultAiInterviewSettings(): AiInterviewSettings {
  return {
    default_interview_mode: "ADAPTIVE",
    default_duration_minutes: 40,
    default_question_count: 7,
    tab_switch_warning_limit: aiInterviewConfig.tabSwitchWarningLimit,
    look_away_warning_limit: aiInterviewConfig.lookAwayWarningLimit,
    video_retention_count: aiInterviewConfig.videoRetentionCount,
    adaptive_coverage: "60% mandatory · 25% projects · 15% scenarios",
    difficulty_progression: "Two strong raises depth · two weak lowers depth",
    updated_at: null,
    source: "default",
  };
}

export async function getAiInterviewSettings(): Promise<AiInterviewSettings> {
  try {
    const res = await query(
      `SELECT
         default_interview_mode,
         default_duration_minutes,
         default_question_count,
         tab_switch_warning_limit,
         look_away_warning_limit,
         video_retention_count,
         adaptive_coverage,
         difficulty_progression,
         updated_at
       FROM ai_interview_settings
       WHERE id = 1
       LIMIT 1`,
      [],
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (!row) return defaultAiInterviewSettings();
    const fallback = defaultAiInterviewSettings();
    return {
      default_interview_mode: row.default_interview_mode === "FIXED" ? "FIXED" : "ADAPTIVE",
      default_duration_minutes: Number(row.default_duration_minutes ?? fallback.default_duration_minutes),
      default_question_count: Number(row.default_question_count ?? fallback.default_question_count),
      tab_switch_warning_limit: Number(row.tab_switch_warning_limit ?? fallback.tab_switch_warning_limit),
      look_away_warning_limit: Number(row.look_away_warning_limit ?? fallback.look_away_warning_limit),
      video_retention_count: Number(row.video_retention_count ?? fallback.video_retention_count),
      adaptive_coverage: String(row.adaptive_coverage || fallback.adaptive_coverage),
      difficulty_progression: String(row.difficulty_progression || fallback.difficulty_progression),
      updated_at: row.updated_at ? new Date(String(row.updated_at)).toISOString() : null,
      source: "database",
    };
  } catch (err: any) {
    if (err?.code === "42P01") return defaultAiInterviewSettings();
    throw err;
  }
}

export async function updateAiInterviewSettings(
  input: z.infer<typeof aiInterviewSettingsSchema>,
  actorUserId: number,
): Promise<AiInterviewSettings> {
  const res = await query(
    `INSERT INTO ai_interview_settings (
       id,
       default_interview_mode,
       default_duration_minutes,
       default_question_count,
       tab_switch_warning_limit,
       look_away_warning_limit,
       video_retention_count,
       adaptive_coverage,
       difficulty_progression,
       updated_by_user_id,
       updated_at
     ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
     ON CONFLICT (id) DO UPDATE SET
       default_interview_mode = EXCLUDED.default_interview_mode,
       default_duration_minutes = EXCLUDED.default_duration_minutes,
       default_question_count = EXCLUDED.default_question_count,
       tab_switch_warning_limit = EXCLUDED.tab_switch_warning_limit,
       look_away_warning_limit = EXCLUDED.look_away_warning_limit,
       video_retention_count = EXCLUDED.video_retention_count,
       adaptive_coverage = EXCLUDED.adaptive_coverage,
       difficulty_progression = EXCLUDED.difficulty_progression,
       updated_by_user_id = EXCLUDED.updated_by_user_id,
       updated_at = NOW()
     RETURNING
       default_interview_mode,
       default_duration_minutes,
       default_question_count,
       tab_switch_warning_limit,
       look_away_warning_limit,
       video_retention_count,
       adaptive_coverage,
       difficulty_progression,
       updated_at`,
    [
      input.default_interview_mode,
      input.default_duration_minutes,
      input.default_question_count,
      input.tab_switch_warning_limit,
      input.look_away_warning_limit,
      input.video_retention_count,
      input.adaptive_coverage,
      input.difficulty_progression,
      actorUserId,
    ],
  );
  const row = res.rows[0] as Record<string, unknown>;
  return {
    default_interview_mode: row.default_interview_mode === "FIXED" ? "FIXED" : "ADAPTIVE",
    default_duration_minutes: Number(row.default_duration_minutes),
    default_question_count: Number(row.default_question_count),
    tab_switch_warning_limit: Number(row.tab_switch_warning_limit),
    look_away_warning_limit: Number(row.look_away_warning_limit),
    video_retention_count: Number(row.video_retention_count),
    adaptive_coverage: String(row.adaptive_coverage),
    difficulty_progression: String(row.difficulty_progression),
    updated_at: row.updated_at ? new Date(String(row.updated_at)).toISOString() : null,
    source: "database",
  };
}
