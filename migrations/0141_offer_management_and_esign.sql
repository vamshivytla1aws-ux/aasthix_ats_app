-- 0141_offer_management_and_esign.sql
-- Additive schema for Offer Management, multi-step Approval Chains,
-- dynamic Offer Letter Templates, and E-Signature (built-in, Zoho Sign, DocuSign).

CREATE TABLE IF NOT EXISTS offer_templates (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  employment_type TEXT NOT NULL DEFAULT 'Full Time',
  subject_template TEXT NOT NULL,
  body_template TEXT NOT NULL,
  default_expiry_days INT NOT NULL DEFAULT 7 CHECK (default_expiry_days >= 1 AND default_expiry_days <= 90),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS offers (
  id BIGSERIAL PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  job_id BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  template_id BIGINT REFERENCES offer_templates(id) ON DELETE SET NULL,
  parent_offer_id BIGINT REFERENCES offers(id) ON DELETE SET NULL,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),

  -- Core offer details
  designation TEXT NOT NULL,
  company_name TEXT NOT NULL DEFAULT 'AASTHIX',
  department TEXT,
  work_location TEXT,
  employment_type TEXT NOT NULL DEFAULT 'Full Time',
  currency TEXT NOT NULL DEFAULT 'INR',
  ctc_annual NUMERIC(14, 2) NOT NULL CHECK (ctc_annual >= 0),
  fixed_pay NUMERIC(14, 2) CHECK (fixed_pay IS NULL OR fixed_pay >= 0),
  variable_pay NUMERIC(14, 2) CHECK (variable_pay IS NULL OR variable_pay >= 0),
  joining_bonus NUMERIC(14, 2) CHECK (joining_bonus IS NULL OR joining_bonus >= 0),
  probation_months INT NOT NULL DEFAULT 6 CHECK (probation_months >= 0 AND probation_months <= 24),
  notice_period_days INT NOT NULL DEFAULT 30 CHECK (notice_period_days >= 0 AND notice_period_days <= 180),
  joining_date DATE,
  expiry_date DATE,
  signatory_name TEXT,
  signatory_title TEXT,
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT,

  -- Rendered snapshot frozen when submitted/sent
  rendered_subject TEXT,
  rendered_body TEXT,

  -- Workflow status
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN (
      'draft',
      'pending_approval',
      'approved',
      'rejected',
      'sent',
      'viewed',
      'signed',
      'declined',
      'expired',
      'withdrawn'
    )
  ),

  -- E-Signature tracking
  esign_provider TEXT NOT NULL DEFAULT 'built_in' CHECK (
    esign_provider IN ('built_in', 'zoho_sign', 'docusign')
  ),
  esign_envelope_id TEXT,
  esign_status TEXT,
  esign_signing_url TEXT,
  public_token_hash TEXT UNIQUE,
  pdf_sha256 TEXT,
  signed_pdf_sha256 TEXT,
  signed_by_name TEXT,
  signed_ip TEXT,
  signed_user_agent TEXT,
  declined_reason TEXT,
  approved_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  viewed_at TIMESTAMPTZ,
  signed_at TIMESTAMPTZ,
  withdrawn_at TIMESTAMPTZ,

  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_offers_application_created
  ON offers (application_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_offers_candidate_created
  ON offers (candidate_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_offers_status_updated
  ON offers (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_offers_esign_envelope
  ON offers (esign_provider, esign_envelope_id)
  WHERE esign_envelope_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS offer_approval_steps (
  id BIGSERIAL PRIMARY KEY,
  offer_id BIGINT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  step_order INT NOT NULL CHECK (step_order >= 1 AND step_order <= 10),
  step_label TEXT NOT NULL,
  approver_role TEXT,
  approver_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (
    status IN ('waiting', 'pending', 'approved', 'rejected', 'skipped')
  ),
  comment TEXT,
  decided_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (offer_id, step_order)
);

CREATE INDEX IF NOT EXISTS idx_offer_approval_steps_pending_user
  ON offer_approval_steps (approver_user_id, status)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS offer_events (
  id BIGSERIAL PRIMARY KEY,
  offer_id BIGINT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  actor_label TEXT,
  message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_offer_events_offer_created
  ON offer_events (offer_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS offer_esign_webhook_events (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('zoho_sign', 'docusign')),
  external_event_id TEXT NOT NULL,
  envelope_id TEXT,
  event_type TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, external_event_id)
);

-- Seed 2 default India-ready templates idempotently
INSERT INTO offer_templates (slug, name, employment_type, subject_template, body_template, default_expiry_days, is_default, is_active)
VALUES
(
  'standard_full_time_in',
  'Standard Full-Time Offer (India)',
  'Full Time',
  'Offer of Employment: {{designation}} at {{company_name}} ({{offer_ref}})',
  E'Dear {{candidate_name}},\n\nWe are delighted to offer you the position of {{designation}} in the {{department}} team at {{company_name}}, based at {{work_location}}.\n\n1. Compensation Package\nYour total annual Cost to Company (CTC) will be {{ctc_annual}} ({{ctc_monthly}} per month gross equivalent). Fixed Pay: {{fixed_pay}}. Variable / Performance Pay: {{variable_pay}}. Joining Bonus: {{joining_bonus}}.\n\n2. Date of Joining & Offer Validity\nYour anticipated start date is {{joining_date}}. This offer remains open for acceptance until {{expiry_date}}.\n\n3. Probation & Notice Period\nYou will be on a probation period of {{probation_months}} months from your date of joining. Following confirmation, the standard notice period is {{notice_period_days}} days by either party.\n\n4. Terms & Confidentiality\nThis offer is contingent upon satisfactory completion of background verification and submission of required onboarding documents. You agree to maintain confidentiality of all company and client information during and after your employment.\n\nPlease review and electronically sign below to confirm your acceptance. We look forward to welcoming you to {{company_name}}!\n\nWarm regards,\n{{signatory_name}}\n{{signatory_title}}\n{{company_name}}',
  7,
  TRUE,
  TRUE
),
(
  'contractor_agreement_in',
  'Contractor / Consultant Offer (India)',
  'Contract',
  'Consulting Engagement Offer: {{designation}} at {{company_name}} ({{offer_ref}})',
  E'Dear {{candidate_name}},\n\n{{company_name}} is pleased to offer you a consulting engagement as {{designation}} ({{employment_type}}) working from {{work_location}}.\n\n1. Consulting Fee\nYour annualized engagement fee will be {{ctc_annual}} ({{ctc_monthly}} per month equivalent), payable against approved monthly invoices and subject to applicable TDS regulations.\n\n2. Start Date & Validity\nYour tentative start date is {{joining_date}}. Please accept this engagement offer by {{expiry_date}}.\n\n3. Notice Period\nEither party may terminate this engagement with {{notice_period_days}} days written notice.\n\n4. Confidentiality & IP\nAll work product created during the engagement belongs to {{company_name}} (or its designated client), and standard confidentiality obligations apply.\n\nPlease sign electronically below to accept these terms.\n\nBest regards,\n{{signatory_name}}\n{{signatory_title}}\n{{company_name}}',
  7,
  FALSE,
  TRUE
)
ON CONFLICT (slug) DO NOTHING;
