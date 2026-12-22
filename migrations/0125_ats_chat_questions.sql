ALTER TABLE recruitment_bot_mentions ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE recruitment_bot_mentions ADD COLUMN IF NOT EXISTS outcome TEXT;
ALTER TABLE recruitment_report_deliveries ADD COLUMN IF NOT EXISTS board_context JSONB;
ALTER TABLE recruitment_chat_turns ADD COLUMN IF NOT EXISTS board_context JSONB;

CREATE INDEX IF NOT EXISTS recruitment_chat_pending_idx
  ON recruitment_bot_mentions(created_at, message_id) WHERE finished_at IS NULL;
