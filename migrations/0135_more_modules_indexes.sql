-- More modules reliability indexes & constraints (idempotent).
-- Scope: Screening, Recruitment Intelligence, and Admin / Audit ONLY.
-- Finance tables are intentionally NOT touched in this migration.

-- 1. Screening checks & indexes
DO $$
BEGIN
  IF to_regclass('public.screening_tests') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'screening_tests_score_range_check'
    ) THEN
      ALTER TABLE screening_tests
        ADD CONSTRAINT screening_tests_score_range_check
        CHECK (score IS NULL OR (score >= 0 AND score <= 100));
    END IF;
    EXECUTE 'CREATE INDEX IF NOT EXISTS screening_tests_job_id_idx ON screening_tests (job_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS screening_tests_created_by_idx ON screening_tests (created_by_user_id)';
  END IF;

  IF to_regclass('public.screening_audit_events') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS screening_audit_events_type_app_idx ON screening_audit_events (event_type, application_id)';
  END IF;
END $$;

-- 2. Recruitment Intelligence indexes
DO $$
BEGIN
  IF to_regclass('public.recruitment_sheet_submissions') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS rsi_email_key_idx ON recruitment_sheet_submissions (email_key) WHERE email_key IS NOT NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS rsi_phone_key_idx ON recruitment_sheet_submissions (phone_key) WHERE phone_key IS NOT NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS rsi_status_idx ON recruitment_sheet_submissions (status)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS rsi_missing_since_idx ON recruitment_sheet_submissions (missing_since) WHERE missing_since IS NOT NULL';
  END IF;

  IF to_regclass('public.recruitment_sheet_changes') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS rsc_submission_detected_idx ON recruitment_sheet_changes (submission_id, detected_at DESC)';
  END IF;

  IF to_regclass('public.recruitment_followup_alerts') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS rfa_submission_idx ON recruitment_followup_alerts (submission_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS rfa_open_owner_idx ON recruitment_followup_alerts (resolved_at, owner_user_id) WHERE resolved_at IS NULL';
  END IF;
END $$;

-- 3. Admin / Audit / Governance indexes
DO $$
BEGIN
  IF to_regclass('public.app_audit_events') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS app_audit_events_created_at_idx ON app_audit_events (created_at DESC)';
  END IF;

  IF to_regclass('public.user_invites') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS user_invites_created_at_idx ON user_invites (created_at DESC)';
  END IF;

  IF to_regclass('public.compliance_legal_holds') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS compliance_legal_holds_entity_idx ON compliance_legal_holds (org_id, entity_type, entity_id)';
  END IF;

  IF to_regclass('public.compliance_export_requests') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS compliance_export_requests_status_idx ON compliance_export_requests (org_id, status, created_at DESC)';
  END IF;

  IF to_regclass('public.integration_runs') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS integration_runs_connector_created_idx ON integration_runs (connector_id, created_at DESC)';
  END IF;

  IF to_regclass('public.slo_metrics') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS slo_metrics_key_measured_idx ON slo_metrics (metric_key, measured_at DESC)';
  END IF;

  IF to_regclass('public.ai_governance_drift_signals') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS ai_gov_drift_workflow_created_idx ON ai_governance_drift_signals (workflow_key, created_at DESC)';
  END IF;
END $$;
