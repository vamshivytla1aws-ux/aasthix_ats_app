-- HRMS reliability: pending self-service bank/statutory ID verification & in-app HRMS alerts.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS pending_payslip_details JSONB;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS pending_payslip_details_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS hrms_notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  href TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hrms_notifications_user_unread
  ON hrms_notifications (user_id, created_at DESC)
  WHERE read_at IS NULL;
