-- 0146_offer_sent_whatsapp_and_hot_fk_indexes.sql
-- Phase 2:
-- 1. Seed dedicated `offer_sent` WhatsApp Utility template (3 variables) so Offer dispatch matches key & param count.
-- 2. Add missing B-tree indexes on hot foreign keys (guarded safely so partial/test schemas succeed cleanly).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'whatsapp_templates') THEN
    INSERT INTO whatsapp_templates (
      key, meta_template_name, language_code, category, body_preview, variables_count, active
    ) VALUES (
      'offer_sent',
      'offer_sent_v1',
      'en',
      'UTILITY',
      'Hi {{1}}, congratulations! Your offer letter for {{2}} has been sent to your email ({{3}}). Please review and sign electronically. Reply STOP to opt out.',
      3,
      TRUE
    )
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;

-- Hot unindexed FK B-tree indexes
DO $$
DECLARE
  idx_def RECORD;
BEGIN
  FOR idx_def IN
    SELECT * FROM (VALUES
      ('idx_finance_voucher_lines_voucher_id', 'finance_voucher_lines', 'voucher_id'),
      ('idx_alerts_application_id', 'alerts', 'application_id'),
      ('idx_offers_job_id', 'offers', 'job_id'),
      ('idx_hrms_payslip_revisions_payslip_id', 'hrms_payslip_revisions', 'payslip_id'),
      ('idx_hrms_payroll_batch_items_employee_id', 'hrms_payroll_batch_items', 'employee_id'),
      ('idx_hrms_payroll_batch_items_payslip_id', 'hrms_payroll_batch_items', 'payslip_id'),
      ('idx_ai_match_job_items_candidate_id', 'ai_match_job_items', 'candidate_id'),
      ('idx_careers_funnel_events_job_id', 'careers_funnel_events', 'job_id'),
      ('idx_chat_call_participants_user_id', 'chat_call_participants', 'user_id'),
      ('idx_chat_call_signals_from_user_id', 'chat_call_signals', 'from_user_id'),
      ('idx_chat_call_signals_to_user_id', 'chat_call_signals', 'to_user_id'),
      ('idx_payslips_salary_structure_id', 'payslips', 'salary_structure_id'),
      ('idx_payroll_run_items_employee_id', 'payroll_run_items', 'employee_id'),
      ('idx_payroll_run_items_payslip_id', 'payroll_run_items', 'payslip_id')
    ) AS t(index_name, table_name, column_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = idx_def.table_name
        AND column_name = idx_def.column_name
    ) THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON %I (%I)',
        idx_def.index_name,
        idx_def.table_name,
        idx_def.column_name
      );
    END IF;
  END LOOP;
END $$;
