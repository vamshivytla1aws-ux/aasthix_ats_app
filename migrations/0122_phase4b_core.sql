-- Phase 4B: Standalone modules (idempotent)

CREATE TABLE IF NOT EXISTS client_portal_invites (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'Hiring Manager Review',
  token_hash TEXT NOT NULL UNIQUE,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_client_portal_invites_client
  ON client_portal_invites (client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS client_portal_feedback (
  id BIGSERIAL PRIMARY KEY,
  invite_id BIGINT NOT NULL REFERENCES client_portal_invites(id) ON DELETE CASCADE,
  application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('shortlist', 'hold', 'reject')),
  comment TEXT,
  reviewer_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (invite_id, application_id)
);

CREATE TABLE IF NOT EXISTS placement_fees (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  job_id BIGINT REFERENCES jobs(id) ON DELETE SET NULL,
  candidate_id BIGINT REFERENCES candidates(id) ON DELETE SET NULL,
  application_id BIGINT REFERENCES applications(id) ON DELETE SET NULL,
  invoice_number TEXT,
  amount_inr NUMERIC(14,2) NOT NULL CHECK (amount_inr >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'invoiced', 'paid', 'cancelled')),
  due_date DATE,
  paid_at TIMESTAMPTZ,
  notes TEXT,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_placement_fees_client
  ON placement_fees (client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS interview_booking_links (
  id BIGSERIAL PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  duration_minutes INTEGER NOT NULL DEFAULT 45 CHECK (duration_minutes BETWEEN 15 AND 240),
  slot_options JSONB NOT NULL DEFAULT '[]'::jsonb,
  booked_slot_at TIMESTAMPTZ,
  booked_by_email TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'booked', 'cancelled', 'expired')),
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_interview_booking_links_app
  ON interview_booking_links (application_id, created_at DESC);

CREATE TABLE IF NOT EXISTS hrms_assets (
  id BIGSERIAL PRIMARY KEY,
  asset_tag TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'laptop' CHECK (category IN ('laptop', 'monitor', 'phone', 'accessory', 'software', 'other')),
  serial_number TEXT,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'assigned', 'maintenance', 'retired')),
  assigned_to_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ,
  returned_at TIMESTAMPTZ,
  purchase_date DATE,
  cost_inr NUMERIC(14,2) CHECK (cost_inr IS NULL OR cost_inr >= 0),
  notes TEXT,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hrms_assets_assignee
  ON hrms_assets (assigned_to_user_id, status);

CREATE TABLE IF NOT EXISTS hrms_reimbursements (
  id BIGSERIAL PRIMARY KEY,
  employee_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'reimbursement' CHECK (kind IN ('reimbursement', 'arrear', 'loan')),
  category TEXT NOT NULL DEFAULT 'travel',
  title TEXT NOT NULL,
  amount_inr NUMERIC(14,2) NOT NULL CHECK (amount_inr > 0),
  incurred_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'paid')),
  decision_note TEXT,
  decided_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  repayment_months INTEGER CHECK (repayment_months IS NULL OR repayment_months BETWEEN 1 AND 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hrms_reimbursements_emp_status
  ON hrms_reimbursements (employee_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS talent_pools (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS talent_pool_members (
  pool_id BIGINT NOT NULL REFERENCES talent_pools(id) ON DELETE CASCADE,
  candidate_id BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  added_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (pool_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS jd_templates (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  department TEXT,
  employment_type TEXT NOT NULL DEFAULT 'Full Time',
  experience_requirement TEXT,
  description TEXT NOT NULL,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
