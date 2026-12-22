-- Aasthix AI Bot overhaul (phase streaming, multi-turn memory, error tracking)
-- and recruiter daily activity tracking (stage history + missing activity_timeline).

ALTER TABLE recruitment_bot_mentions
  ADD COLUMN IF NOT EXISTS phase TEXT,
  ADD COLUMN IF NOT EXISTS phase_detail TEXT,
  ADD COLUMN IF NOT EXISTS error_code TEXT,
  ADD COLUMN IF NOT EXISTS error_detail TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE recruitment_chat_turns
  ADD COLUMN IF NOT EXISTS assistant_reply TEXT,
  ADD COLUMN IF NOT EXISTS sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS entity_context JSONB,
  ADD COLUMN IF NOT EXISTS conversation_id BIGINT REFERENCES conversations(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS recruitment_chat_turns_conv_idx
  ON recruitment_chat_turns(conversation_id, id DESC)
  WHERE conversation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS application_stage_history (
  id BIGSERIAL PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_stage TEXT,
  to_stage TEXT NOT NULL,
  changed_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'api',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS application_stage_history_actor_date_idx
  ON application_stage_history(changed_by_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS application_stage_history_app_date_idx
  ON application_stage_history(application_id, created_at DESC);

-- Previously referenced by app/api/applications/route.ts without a migration (silently skipped on 42P01).
CREATE TABLE IF NOT EXISTS activity_timeline (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  candidate_id BIGINT REFERENCES candidates(id) ON DELETE SET NULL,
  application_id BIGINT REFERENCES applications(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS activity_timeline_app_idx
  ON activity_timeline(application_id, created_at DESC)
  WHERE application_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS activity_timeline_user_date_idx
  ON activity_timeline(user_id, created_at DESC)
  WHERE user_id IS NOT NULL;
