CREATE TABLE IF NOT EXISTS finance_books (
  workspace_id BIGINT PRIMARY KEY REFERENCES finance_workspaces(id),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  financial_year_start INT NOT NULL DEFAULT 4 CHECK (financial_year_start = 4),
  settings JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS finance_book_commands (
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY(workspace_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS finance_restore_history (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_workspaces(id),
  actor_id BIGINT REFERENCES users(id),
  previous_archive JSONB NOT NULL,
  restored_checksum TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS finance_book_accounts (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset','liability','equity','income','expense')),
  partner_id BIGINT REFERENCES finance_partners(id),
  is_bank BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (workspace_id,code),
  UNIQUE (id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_vouchers (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  voucher_date DATE NOT NULL,
  kind TEXT NOT NULL,
  narration TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  actor_id BIGINT REFERENCES users(id),
  reverses_id BIGINT UNIQUE REFERENCES finance_vouchers(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id,idempotency_key),
  UNIQUE (id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_voucher_lines (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  voucher_id BIGINT NOT NULL,
  account_id BIGINT NOT NULL,
  debit_minor BIGINT NOT NULL DEFAULT 0,
  credit_minor BIGINT NOT NULL DEFAULT 0,
  CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0)),
  FOREIGN KEY (voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id),
  FOREIGN KEY (account_id,workspace_id) REFERENCES finance_book_accounts(id,workspace_id)
);
CREATE INDEX IF NOT EXISTS finance_voucher_period_idx ON finance_vouchers(workspace_id,voucher_date,id);
CREATE INDEX IF NOT EXISTS finance_line_account_idx ON finance_voucher_lines(workspace_id,account_id,voucher_id);
CREATE TABLE IF NOT EXISTS finance_source_archive (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  source_table TEXT NOT NULL,
  source_id BIGINT NOT NULL,
  original JSONB NOT NULL,
  UNIQUE (workspace_id,source_table,source_id)
);
CREATE TABLE IF NOT EXISTS finance_migration_reviews (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  source_id BIGINT NOT NULL,
  reason TEXT NOT NULL,
  voucher_id BIGINT,
  resolved_by BIGINT REFERENCES users(id),
  resolution_note TEXT,
  source_hash TEXT NOT NULL,
  UNIQUE(workspace_id,source_id),
  FOREIGN KEY (voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_book_audit (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  actor_id BIGINT REFERENCES users(id),
  action TEXT NOT NULL,
  detail JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS finance_partner_agreements (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  partner_id BIGINT NOT NULL REFERENCES finance_partners(id),
  from_date DATE NOT NULL,
  to_date DATE NOT NULL CHECK (to_date >= from_date),
  commitment_minor BIGINT NOT NULL CHECK (commitment_minor >= 0),
  note TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS finance_period_locks (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  from_date DATE NOT NULL,
  to_date DATE NOT NULL CHECK (to_date >= from_date),
  reason TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id),
  UNIQUE(workspace_id,from_date,to_date)
);
CREATE TABLE IF NOT EXISTS finance_billing_documents (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  kind TEXT NOT NULL CHECK (kind IN ('invoice','bill')),
  counterparty TEXT NOT NULL,
  number TEXT NOT NULL,
  due_date DATE NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  net_minor BIGINT NOT NULL CHECK (net_minor > 0),
  tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  voucher_id BIGINT NOT NULL,
  UNIQUE(workspace_id,kind,number),
  UNIQUE(id,workspace_id),
  FOREIGN KEY (voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_settlements (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  document_id BIGINT NOT NULL,
  voucher_id BIGINT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  tds_minor BIGINT NOT NULL DEFAULT 0 CHECK (tds_minor >= 0 AND tds_minor <= amount_minor),
  is_credit_note BOOLEAN NOT NULL DEFAULT FALSE,
  reversed_by_voucher_id BIGINT UNIQUE REFERENCES finance_vouchers(id),
  FOREIGN KEY (document_id,workspace_id) REFERENCES finance_billing_documents(id,workspace_id),
  FOREIGN KEY (voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id)
);
ALTER TABLE finance_settlements ADD COLUMN IF NOT EXISTS reversed_by_voucher_id BIGINT UNIQUE REFERENCES finance_vouchers(id);
CREATE TABLE IF NOT EXISTS finance_bill_advances (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  counterparty TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('customer','supplier')),
  amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
  voucher_id BIGINT NOT NULL,
  UNIQUE(id,workspace_id),
  FOREIGN KEY(voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_advance_allocations (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  advance_id BIGINT NOT NULL,
  document_id BIGINT NOT NULL,
  voucher_id BIGINT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
  FOREIGN KEY(advance_id,workspace_id) REFERENCES finance_bill_advances(id,workspace_id),
  FOREIGN KEY(document_id,workspace_id) REFERENCES finance_billing_documents(id,workspace_id),
  FOREIGN KEY(voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_advance_refunds (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  advance_id BIGINT NOT NULL,
  voucher_id BIGINT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
  FOREIGN KEY(advance_id,workspace_id) REFERENCES finance_bill_advances(id,workspace_id),
  FOREIGN KEY(voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_bank_imports (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  account_id BIGINT NOT NULL,
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  source_text TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(workspace_id,account_id,sha256),
  UNIQUE(id,workspace_id),
  FOREIGN KEY (account_id,workspace_id) REFERENCES finance_book_accounts(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_bank_rows (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  import_id BIGINT NOT NULL,
  row_number INT NOT NULL,
  entry_date DATE NOT NULL,
  description TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  signed_minor BIGINT NOT NULL CHECK (signed_minor <> 0),
  fingerprint TEXT NOT NULL,
  matched_line_id BIGINT UNIQUE REFERENCES finance_voucher_lines(id),
  matched_by BIGINT REFERENCES users(id),
  matched_at TIMESTAMPTZ,
  UNIQUE(workspace_id,import_id,row_number),
  FOREIGN KEY(import_id,workspace_id) REFERENCES finance_bank_imports(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_reconciliations (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  account_id BIGINT NOT NULL,
  as_of DATE NOT NULL,
  statement_minor BIGINT NOT NULL,
  book_minor BIGINT NOT NULL,
  outstanding_debit_minor BIGINT NOT NULL,
  outstanding_credit_minor BIGINT NOT NULL,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY(account_id,workspace_id) REFERENCES finance_book_accounts(id,workspace_id)
);
CREATE TABLE IF NOT EXISTS finance_book_documents (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES finance_books(workspace_id),
  voucher_id BIGINT,
  partner_id BIGINT REFERENCES finance_partners(id),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  content BYTEA NOT NULL,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY(voucher_id,workspace_id) REFERENCES finance_vouchers(id,workspace_id)
);

CREATE OR REPLACE FUNCTION finance_immutable_record() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('finance.verified_restore',true) = 'on' THEN RETURN COALESCE(NEW,OLD); END IF;
  RAISE EXCEPTION 'Posted accounting and source history is immutable. Use a reversal.';
END $$;
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance_source_archive','finance_book_audit','finance_vouchers','finance_voucher_lines'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS finance_immutable ON %I', t);
    EXECUTE format('CREATE TRIGGER finance_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION finance_immutable_record()', t);
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION finance_check_voucher_balance() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE target BIGINT; count_lines BIGINT; delta NUMERIC;
BEGIN
  IF TG_TABLE_NAME = 'finance_vouchers' THEN target := NEW.id;
  ELSE target := NEW.voucher_id;
  END IF;
  SELECT count(*),COALESCE(sum(debit_minor-credit_minor),0) INTO count_lines,delta FROM finance_voucher_lines WHERE voucher_id=target;
  IF count_lines < 2 OR delta <> 0 THEN RAISE EXCEPTION 'Voucher must have balanced debit and credit lines'; END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS finance_balanced ON finance_vouchers;
CREATE CONSTRAINT TRIGGER finance_balanced AFTER INSERT ON finance_vouchers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_check_voucher_balance();
DROP TRIGGER IF EXISTS finance_balanced ON finance_voucher_lines;
CREATE CONSTRAINT TRIGGER finance_balanced AFTER INSERT ON finance_voucher_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_check_voucher_balance();

CREATE OR REPLACE FUNCTION finance_protect_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('finance.verified_restore',true) IS DISTINCT FROM 'on'
    AND EXISTS (SELECT 1 FROM finance_books WHERE workspace_id=COALESCE(NEW.workspace_id,OLD.workspace_id)) THEN
    RAISE EXCEPTION 'Use Finance bookkeeping. Legacy transaction history is archived.';
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
DROP TRIGGER IF EXISTS finance_legacy_read_only ON finance_transactions;
CREATE TRIGGER finance_legacy_read_only BEFORE INSERT OR UPDATE OR DELETE ON finance_transactions FOR EACH ROW EXECUTE FUNCTION finance_protect_legacy();

INSERT INTO finance_book_accounts(workspace_id,code,name,account_type)
SELECT b.workspace_id,a.code,a.name,a.account_type FROM finance_books b
CROSS JOIN (VALUES ('CUSTOMER_ADV','Customer advances','liability'),('SUPPLIER_ADV','Supplier advances','asset')) AS a(code,name,account_type)
ON CONFLICT(workspace_id,code) DO NOTHING;
