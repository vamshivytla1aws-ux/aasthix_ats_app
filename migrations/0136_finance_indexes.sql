-- Finance performance indexes (strictly additive & idempotent).
-- Does NOT modify, delete, or alter any Finance rows, balances, or constraints.

DO $$
BEGIN
  IF to_regclass('public.finance_settlements') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_settlements_document_id_idx ON finance_settlements (document_id)';
  END IF;

  IF to_regclass('public.finance_advance_allocations') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_adv_alloc_advance_id_idx ON finance_advance_allocations (advance_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_adv_alloc_document_id_idx ON finance_advance_allocations (document_id)';
  END IF;

  IF to_regclass('public.finance_advance_refunds') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_adv_refunds_advance_id_idx ON finance_advance_refunds (advance_id)';
  END IF;

  IF to_regclass('public.finance_book_audit') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_book_audit_ws_id_desc_idx ON finance_book_audit (workspace_id, id DESC)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_book_audit_ws_action_created_idx ON finance_book_audit (workspace_id, action, created_at)';
  END IF;

  IF to_regclass('public.finance_reconciliations') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_reconciliations_ws_acct_date_idx ON finance_reconciliations (workspace_id, account_id, as_of DESC)';
  END IF;

  IF to_regclass('public.finance_migration_reviews') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_migration_reviews_ws_voucher_idx ON finance_migration_reviews (workspace_id, voucher_id)';
  END IF;

  IF to_regclass('public.finance_partner_agreements') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS finance_partner_agreements_lookup_idx ON finance_partner_agreements (workspace_id, partner_id, from_date, to_date)';
  END IF;
END $$;
