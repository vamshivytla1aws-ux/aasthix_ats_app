-- Meta WhatsApp Business Cloud API integration (strictly additive & idempotent)

ALTER TABLE candidates
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_source TEXT,
  ADD COLUMN IF NOT EXISTS whatsapp_opted_out_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS whatsapp_e164 TEXT;

CREATE INDEX IF NOT EXISTS candidates_whatsapp_e164_idx
  ON candidates (whatsapp_e164)
  WHERE whatsapp_e164 IS NOT NULL;

CREATE TABLE IF NOT EXISTS whatsapp_templates (
  id BIGSERIAL PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  meta_template_name TEXT NOT NULL,
  language_code TEXT NOT NULL DEFAULT 'en',
  category TEXT NOT NULL DEFAULT 'UTILITY'
    CHECK (category IN ('UTILITY', 'MARKETING', 'AUTHENTICATION')),
  body_preview TEXT NOT NULL,
  variables_count INT NOT NULL DEFAULT 0 CHECK (variables_count >= 0 AND variables_count <= 20),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO whatsapp_templates (key, meta_template_name, language_code, category, body_preview, variables_count)
VALUES
  (
    'interview_scheduled',
    'interview_scheduled_v1',
    'en',
    'UTILITY',
    'Hi {{1}}, your interview for {{2}} at {{3}} is scheduled on {{4}} IST. Join link: {{5}}. Reply STOP to opt out.',
    5
  ),
  (
    'interview_reminder',
    'interview_reminder_v1',
    'en',
    'UTILITY',
    'Reminder: Hi {{1}}, your interview for {{2}} is coming up on {{3}} IST. Link: {{4}}. Reply STOP to opt out.',
    4
  ),
  (
    'screening_invite',
    'screening_invite_v1',
    'en',
    'UTILITY',
    'Hi {{1}}, please complete your screening assessment for {{2}} before {{3}}: {{4}}. Reply STOP to opt out.',
    4
  ),
  (
    'self_schedule_invite',
    'self_schedule_invite_v1',
    'en',
    'UTILITY',
    'Hi {{1}}, please pick your preferred interview slot for {{2}} here: {{3}}. Reply STOP to opt out.',
    3
  ),
  (
    'ai_interview_invite',
    'ai_interview_invite_v1',
    'en',
    'UTILITY',
    'Hi {{1}}, your AI interview link for {{2}} is ready (valid until {{3}}): {{4}}. Reply STOP to opt out.',
    4
  )
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id BIGSERIAL PRIMARY KEY,
  candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  application_id BIGINT REFERENCES applications(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  message_type TEXT NOT NULL CHECK (message_type IN ('template', 'text')),
  template_name TEXT,
  body_text TEXT NOT NULL,
  provider_message_id TEXT UNIQUE,
  phone_e164 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'received')),
  error_code TEXT,
  error_message TEXT,
  sent_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  raw_status_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS whatsapp_messages_candidate_created_idx
  ON whatsapp_messages (candidate_id, created_at DESC);

CREATE INDEX IF NOT EXISTS whatsapp_messages_application_created_idx
  ON whatsapp_messages (application_id, created_at DESC)
  WHERE application_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS whatsapp_messages_phone_created_idx
  ON whatsapp_messages (phone_e164, created_at DESC);

CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
  id BIGSERIAL PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS whatsapp_webhook_events_received_idx
  ON whatsapp_webhook_events (received_at DESC);
