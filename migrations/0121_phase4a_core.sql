-- Phase 4A: Self-contained high-value differentiators (idempotent)

CREATE TABLE IF NOT EXISTS sla_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  stale_in_stage_days INTEGER NOT NULL DEFAULT 7 CHECK (stale_in_stage_days BETWEEN 1 AND 180),
  interview_overdue_hours INTEGER NOT NULL DEFAULT 2 CHECK (interview_overdue_hours BETWEEN 1 AND 168),
  updated_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO sla_settings (id, stale_in_stage_days, interview_overdue_hours)
VALUES (1, 7, 2)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS cron_job_runs (
  id BIGSERIAL PRIMARY KEY,
  job_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  duration_ms INTEGER,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_text TEXT
);

CREATE INDEX IF NOT EXISTS idx_cron_job_runs_name_started
  ON cron_job_runs (job_name, started_at DESC);

-- Extend timesheet_headers to support manager/admin approval workflow
ALTER TABLE timesheet_headers
  DROP CONSTRAINT IF EXISTS timesheet_headers_status_check;

ALTER TABLE timesheet_headers
  ADD CONSTRAINT timesheet_headers_status_check
  CHECK (status IN ('draft', 'submitted', 'approved', 'rejected'));

ALTER TABLE timesheet_headers
  ADD COLUMN IF NOT EXISTS reviewed_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS review_note TEXT;

-- Peer / 360-degree feedback for performance cycles
CREATE TABLE IF NOT EXISTS performance_peer_feedback (
  id BIGSERIAL PRIMARY KEY,
  cycle_id BIGINT NOT NULL REFERENCES performance_cycles(id) ON DELETE CASCADE,
  employee_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewer_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  relationship TEXT NOT NULL DEFAULT 'peer' CHECK (relationship IN ('peer', 'direct_report', 'cross_functional', 'manager')),
  strengths TEXT,
  growth_areas TEXT,
  rating NUMERIC(4,2) CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cycle_id, employee_id, reviewer_user_id)
);

CREATE INDEX IF NOT EXISTS idx_perf_peer_feedback_cycle_emp
  ON performance_peer_feedback (cycle_id, employee_id);
