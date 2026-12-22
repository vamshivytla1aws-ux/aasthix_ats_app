CREATE TABLE IF NOT EXISTS recruitment_sheet_source (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  spreadsheet_id TEXT NOT NULL,
  worksheet TEXT NOT NULL,
  header_row INTEGER NOT NULL CHECK (header_row BETWEEN 1 AND 100),
  column_mapping JSONB NOT NULL DEFAULT '{}',
  recruiter_mapping JSONB NOT NULL DEFAULT '{}',
  sync_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  interval_minutes INTEGER NOT NULL DEFAULT 5 CHECK (interval_minutes BETWEEN 5 AND 120),
  last_attempt_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  overdue_hours INTEGER NOT NULL DEFAULT 48 CHECK (overdue_hours BETWEEN 1 AND 720),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS recruitment_sheet_submissions (
  id BIGSERIAL PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES recruitment_sheet_source(id),
  worksheet TEXT NOT NULL,
  source_no TEXT NOT NULL,
  submitted_on DATE NOT NULL,
  recruiter TEXT NOT NULL,
  recruiter_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  client TEXT NOT NULL,
  role TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  candidate TEXT NOT NULL,
  email_key TEXT,
  phone_key TEXT,
  notice_days INTEGER,
  current_ctc_paise BIGINT,
  expected_ctc_paise BIGINT,
  feedback TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  status_origin TEXT NOT NULL,
  next_action TEXT NOT NULL DEFAULT '',
  suggested_status TEXT,
  fingerprint TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  missing_since TIMESTAMPTZ,
  UNIQUE (source_id, worksheet, source_no)
);
CREATE INDEX IF NOT EXISTS recruitment_sheet_submissions_date ON recruitment_sheet_submissions(submitted_on);
CREATE INDEX IF NOT EXISTS recruitment_sheet_submissions_owner ON recruitment_sheet_submissions(recruiter_user_id, submitted_on);

CREATE TABLE IF NOT EXISTS recruitment_sheet_changes (
  id BIGSERIAL PRIMARY KEY,
  submission_id BIGINT NOT NULL REFERENCES recruitment_sheet_submissions(id),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  changed_fields TEXT[] NOT NULL,
  previous_status TEXT NOT NULL,
  current_status TEXT NOT NULL,
  previous_feedback TEXT NOT NULL,
  current_feedback TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS recruitment_sheet_changes_date ON recruitment_sheet_changes(detected_at, submission_id);

CREATE TABLE IF NOT EXISTS recruitment_sheet_sync_runs (
  id BIGSERIAL PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ok BOOLEAN,
  counts JSONB NOT NULL DEFAULT '{}',
  error TEXT
);
CREATE TABLE IF NOT EXISTS recruitment_sheet_issues (
  issue_key TEXT PRIMARY KEY,
  issue_type TEXT NOT NULL,
  source_no TEXT,
  row_hint INTEGER,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by BIGINT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS recruitment_chat_turns (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  report_kind TEXT NOT NULL,
  report_period TEXT NOT NULL,
  report_filters JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS recruitment_chat_turns_user ON recruitment_chat_turns(user_id, id DESC);

CREATE TABLE IF NOT EXISTS recruitment_report_targets (
  audience TEXT PRIMARY KEY CHECK (audience IN ('management','recruiting')),
  conversation_id BIGINT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  approved_by BIGINT NOT NULL REFERENCES users(id),
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  enabled BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS recruitment_report_deliveries (
  delivery_key TEXT PRIMARY KEY,
  audience TEXT NOT NULL,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS recruitment_bot_audit (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Dedicated non-login system identity for the existing messages sender relationship.
INSERT INTO users (email, full_name, role, is_active)
VALUES ('recruitment-bot@aasthix.invalid', 'Aasthix AI', 'user', FALSE)
ON CONFLICT (email) DO NOTHING;

CREATE TABLE IF NOT EXISTS recruitment_feedback_cache (
  cache_key TEXT PRIMARY KEY,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS recruitment_submission_links (
  submission_id BIGINT PRIMARY KEY REFERENCES recruitment_sheet_submissions(id),
  application_id BIGINT NOT NULL UNIQUE REFERENCES applications(id) ON DELETE CASCADE,
  linked_by BIGINT NOT NULL REFERENCES users(id),
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS recruitment_report_schedule (
  slot_key TEXT PRIMARY KEY,
  local_time TEXT NOT NULL CHECK (local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  enabled BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO recruitment_report_schedule(slot_key,local_time) VALUES
  ('morning','09:00'), ('pulse-1','11:00'), ('pulse-2','13:00'), ('pulse-3','15:00'),
  ('pulse-4','17:00'), ('eod','18:30'), ('weekly','09:00'), ('monthly','09:00')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS recruitment_bot_mentions (
  message_id BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  requester_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_period TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

-- A newly joined member must not inherit previously approved report text.
-- Ordinary chat messages and the delivery ledger stay in place.
CREATE OR REPLACE FUNCTION recruitment_clear_group_report_history() RETURNS trigger AS $$
BEGIN
  UPDATE messages SET content='Aasthix AI · Previous report. Open /recruitment-intelligence for your current access.'
    WHERE id IN (SELECT message_id FROM recruitment_report_deliveries WHERE conversation_id=NEW.conversation_id)
      AND content <> 'Aasthix AI · Previous report. Open /recruitment-intelligence for your current access.';
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS recruitment_new_member_history ON conversation_members;
CREATE TRIGGER recruitment_new_member_history AFTER INSERT ON conversation_members
FOR EACH ROW EXECUTE FUNCTION recruitment_clear_group_report_history();

CREATE OR REPLACE FUNCTION recruitment_clear_changed_member_history() RETURNS trigger AS $$
DECLARE
  member_id BIGINT;
BEGIN
  IF TG_TABLE_NAME='users' THEN
    member_id := NEW.id;
  ELSIF TG_OP='DELETE' THEN
    member_id := OLD.user_id;
  ELSE
    member_id := NEW.user_id;
  END IF;
  UPDATE messages SET content='Aasthix AI · Previous report. Open /recruitment-intelligence for your current access.'
    WHERE id IN (
      SELECT d.message_id FROM recruitment_report_deliveries d
      JOIN conversation_members cm ON cm.conversation_id=d.conversation_id
      WHERE cm.user_id=member_id
    ) AND content <> 'Aasthix AI · Previous report. Open /recruitment-intelligence for your current access.';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS recruitment_member_role_history ON users;
CREATE TRIGGER recruitment_member_role_history AFTER UPDATE OF role,access_scope,is_active,email ON users
FOR EACH ROW WHEN (OLD.role IS DISTINCT FROM NEW.role OR OLD.access_scope IS DISTINCT FROM NEW.access_scope OR OLD.is_active IS DISTINCT FROM NEW.is_active OR OLD.email IS DISTINCT FROM NEW.email)
EXECUTE FUNCTION recruitment_clear_changed_member_history();
DROP TRIGGER IF EXISTS recruitment_member_permission_history ON user_permissions;
CREATE TRIGGER recruitment_member_permission_history AFTER INSERT OR UPDATE OR DELETE ON user_permissions
FOR EACH ROW EXECUTE FUNCTION recruitment_clear_changed_member_history();

CREATE TABLE IF NOT EXISTS recruitment_followup_alerts (
  alert_key TEXT PRIMARY KEY,
  alert_type TEXT NOT NULL,
  submission_id BIGINT REFERENCES recruitment_sheet_submissions(id),
  severity TEXT NOT NULL CHECK (severity IN ('attention','urgent')),
  owner_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ
);

-- Keep the dedicated system sender outside password setup and employee provisioning.
CREATE OR REPLACE FUNCTION recruitment_protect_system_sender() RETURNS trigger AS $$
BEGIN
  IF OLD.email='recruitment-bot@aasthix.invalid' THEN
    IF TG_OP='DELETE' THEN
      RAISE EXCEPTION 'The recruitment system sender is reserved';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email OR NEW.is_active IS DISTINCT FROM FALSE
       OR NEW.password_hash IS NOT NULL OR NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'The recruitment system sender cannot be provisioned';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS recruitment_protect_sender ON users;
CREATE TRIGGER recruitment_protect_sender BEFORE UPDATE OR DELETE ON users
FOR EACH ROW EXECUTE FUNCTION recruitment_protect_system_sender();
