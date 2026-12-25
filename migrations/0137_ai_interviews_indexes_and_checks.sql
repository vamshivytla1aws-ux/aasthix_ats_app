-- AI Interviews hardening migration (additive & idempotent).
-- Safe for existing production data: widens status CHECKs for 'PARTIAL'/'CANCELLED',
-- drops redundant token_hash index, adds missing indexes, and adds NOT VALID CHECKs.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.ai_interviews') IS NOT NULL THEN
    -- Drop redundant index (secure_token_hash already has a UNIQUE constraint index).
    DROP INDEX IF EXISTS ai_interviews_token_hash_idx;

    -- Widen transcription_status CHECK to allow 'PARTIAL' (emitted by processor.ts).
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'ai_interviews_transcription_status_check'
        AND conrelid = 'public.ai_interviews'::regclass
    ) THEN
      ALTER TABLE ai_interviews DROP CONSTRAINT ai_interviews_transcription_status_check;
    END IF;
    ALTER TABLE ai_interviews
      ADD CONSTRAINT ai_interviews_transcription_status_check
      CHECK (transcription_status IN ('PENDING','PROCESSING','COMPLETED','PARTIAL','FAILED','RETRYING'))
      NOT VALID;

    -- Widen evaluation_status CHECK to allow 'CANCELLED' (emitted by candidate cancel route).
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'ai_interviews_evaluation_status_check'
        AND conrelid = 'public.ai_interviews'::regclass
    ) THEN
      ALTER TABLE ai_interviews DROP CONSTRAINT ai_interviews_evaluation_status_check;
    END IF;
    ALTER TABLE ai_interviews
      ADD CONSTRAINT ai_interviews_evaluation_status_check
      CHECK (evaluation_status IN ('PENDING','PROCESSING','COMPLETED','FAILED','RETRYING','CANCELLED'))
      NOT VALID;

    -- Missing performance indexes.
    CREATE INDEX IF NOT EXISTS ai_interviews_expires_at_idx
      ON ai_interviews (expires_at);
    CREATE INDEX IF NOT EXISTS ai_interviews_status_eval_updated_idx
      ON ai_interviews (status, evaluation_status, updated_at);

    -- Safe NOT VALID score & size CHECK constraints.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interviews_scores_range_check') THEN
      ALTER TABLE ai_interviews
        ADD CONSTRAINT ai_interviews_scores_range_check
        CHECK (
          (overall_score IS NULL OR (overall_score >= 0 AND overall_score <= 100))
          AND (technical_score IS NULL OR (technical_score >= 0 AND technical_score <= 100))
          AND (communication_score IS NULL OR (communication_score >= 0 AND communication_score <= 100))
          AND (experience_relevance_score IS NULL OR (experience_relevance_score >= 0 AND experience_relevance_score <= 100))
        ) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interviews_recording_size_nonneg_check') THEN
      ALTER TABLE ai_interviews
        ADD CONSTRAINT ai_interviews_recording_size_nonneg_check
        CHECK (recording_size IS NULL OR recording_size >= 0) NOT VALID;
    END IF;
  END IF;

  IF to_regclass('public.ai_interview_questions') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS ai_interview_questions_parent_idx
      ON ai_interview_questions (follow_up_parent_question_id)
      WHERE follow_up_parent_question_id IS NOT NULL;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'ai_interview_questions' AND column_name = 'triggering_answer_id'
    ) THEN
      CREATE INDEX IF NOT EXISTS ai_interview_questions_triggering_answer_idx
        ON ai_interview_questions (triggering_answer_id)
        WHERE triggering_answer_id IS NOT NULL;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interview_questions_max_score_pos_check') THEN
      ALTER TABLE ai_interview_questions
        ADD CONSTRAINT ai_interview_questions_max_score_pos_check
        CHECK (max_score > 0 AND order_number >= 1) NOT VALID;
    END IF;
  END IF;

  IF to_regclass('public.ai_interview_answers') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS ai_interview_answers_question_id_idx
      ON ai_interview_answers (question_id);
  END IF;

  IF to_regclass('public.ai_interview_events') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS ai_interview_events_question_id_idx
      ON ai_interview_events (question_id)
      WHERE question_id IS NOT NULL;
  END IF;

  IF to_regclass('public.ai_interview_audit_events') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS ai_interview_audit_actor_idx
      ON ai_interview_audit_events (actor_user_id)
      WHERE actor_user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.ai_interview_recording_chunks') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS ai_interview_recording_chunks_created_idx
      ON ai_interview_recording_chunks (created_at);

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interview_chunks_nonneg_check') THEN
      ALTER TABLE ai_interview_recording_chunks
        ADD CONSTRAINT ai_interview_chunks_nonneg_check
        CHECK (sequence_number >= 0 AND size_bytes >= 0) NOT VALID;
    END IF;
  END IF;

  IF to_regclass('public.ai_interview_evaluations') IS NOT NULL THEN
    -- Add UNIQUE(interview_id, evaluation_version) only when existing rows have no duplicates.
    IF NOT EXISTS (
      SELECT 1 FROM ai_interview_evaluations
      GROUP BY interview_id, evaluation_version
      HAVING COUNT(*) > 1
    ) THEN
      CREATE UNIQUE INDEX IF NOT EXISTS ai_interview_evaluations_interview_version_uidx
        ON ai_interview_evaluations (interview_id, evaluation_version);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interview_evaluations_scores_range_check') THEN
      ALTER TABLE ai_interview_evaluations
        ADD CONSTRAINT ai_interview_evaluations_scores_range_check
        CHECK (
          technical_score BETWEEN 0 AND 100
          AND communication_score BETWEEN 0 AND 100
          AND experience_relevance_score BETWEEN 0 AND 100
          AND overall_score BETWEEN 0 AND 100
        ) NOT VALID;
    END IF;
  END IF;

  IF to_regclass('public.ai_interview_recruiter_questions') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS ai_interview_recruiter_q_consumed_idx
      ON ai_interview_recruiter_questions (consumed_question_id)
      WHERE consumed_question_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ai_interview_recruiter_q_creator_idx
      ON ai_interview_recruiter_questions (created_by_user_id)
      WHERE created_by_user_id IS NOT NULL;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interview_recruiter_q_bounds_check') THEN
      ALTER TABLE ai_interview_recruiter_questions
        ADD CONSTRAINT ai_interview_recruiter_q_bounds_check
        CHECK (max_score > 0 AND sort_order >= 0) NOT VALID;
    END IF;
  END IF;

  IF to_regclass('public.ai_interview_desktop_snapshots') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interview_desktop_snapshots_size_check') THEN
      ALTER TABLE ai_interview_desktop_snapshots
        ADD CONSTRAINT ai_interview_desktop_snapshots_size_check
        CHECK (snapshot_size >= 0) NOT VALID;
    END IF;
  END IF;

  IF to_regclass('public.ai_interview_incident_snapshots') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_interview_incident_snapshots_size_check') THEN
      ALTER TABLE ai_interview_incident_snapshots
        ADD CONSTRAINT ai_interview_incident_snapshots_size_check
        CHECK (snapshot_size >= 0) NOT VALID;
    END IF;
  END IF;
END $$;

COMMIT;
