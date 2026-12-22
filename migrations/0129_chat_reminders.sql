-- Chat reminders (Morning 09:00 AM IST, 1 hour before, 30 min before) with per-alert Dismiss / Snooze / Dismiss-all.

CREATE TABLE IF NOT EXISTS chat_reminders (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  notes TEXT,
  due_at TIMESTAMPTZ NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  morning_hour INTEGER NOT NULL DEFAULT 9 CHECK (morning_hour BETWEEN 0 AND 23),
  notify_morning BOOLEAN NOT NULL DEFAULT TRUE,
  notify_60m BOOLEAN NOT NULL DEFAULT TRUE,
  notify_30m BOOLEAN NOT NULL DEFAULT TRUE,
  post_to_chat BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'dismissed', 'cancelled')),
  dismissed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_reminders_due_active
  ON chat_reminders (due_at)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_chat_reminders_user
  ON chat_reminders (user_id, due_at ASC);

CREATE TABLE IF NOT EXISTS chat_reminder_deliveries (
  id BIGSERIAL PRIMARY KEY,
  reminder_id BIGINT NOT NULL REFERENCES chat_reminders(id) ON DELETE CASCADE,
  recipient_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('morning', '60m', '30m', 'snooze')),
  scheduled_for TIMESTAMPTZ NOT NULL,
  snooze_until TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dismissed_at TIMESTAMPTZ,
  message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  UNIQUE (reminder_id, recipient_user_id, stage)
);

CREATE INDEX IF NOT EXISTS idx_chat_reminder_deliveries_unread
  ON chat_reminder_deliveries (recipient_user_id, delivered_at DESC)
  WHERE dismissed_at IS NULL;
