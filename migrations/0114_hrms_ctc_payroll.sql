CREATE TABLE IF NOT EXISTS hrms_salary_templates (
 id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, version INT NOT NULL DEFAULT 1,
 input_basis TEXT NOT NULL CHECK(input_basis IN ('annual_ctc','monthly_gross','monthly_net')),
 amount NUMERIC(14,2) NOT NULL CHECK(amount>0), active BOOLEAN NOT NULL DEFAULT TRUE,
 created_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(name,version)
);
INSERT INTO hrms_salary_templates(name,input_basis,amount)
SELECT 'Annual CTC '||n||' lakh','annual_ctc',n*100000 FROM unnest(ARRAY[3,6,9,12,15,18,20,24,30]) n
ON CONFLICT(name,version) DO NOTHING;
INSERT INTO hrms_salary_templates(name,input_basis,amount) VALUES('Monthly gross 15000','monthly_gross',15000) ON CONFLICT(name,version) DO NOTHING;
CREATE TABLE IF NOT EXISTS hrms_payroll_policy_versions (
 id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, state_code TEXT NOT NULL, wage_category TEXT NOT NULL,
 effective_from DATE NOT NULL, effective_to DATE NOT NULL CHECK(effective_to>=effective_from),
 rules JSONB NOT NULL, source_references TEXT NOT NULL, approved_by BIGINT NOT NULL REFERENCES users(id), approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS hrms_employee_tax_versions (
 id BIGSERIAL PRIMARY KEY, employee_id BIGINT NOT NULL REFERENCES users(id), financial_year TEXT NOT NULL,
 details JSONB NOT NULL, proof_reference TEXT NOT NULL, approved_by BIGINT NOT NULL REFERENCES users(id), approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS hrms_payroll_tax_rules (
 id BIGSERIAL PRIMARY KEY, financial_year TEXT NOT NULL, regime TEXT NOT NULL CHECK(regime IN ('new_regime','old_regime')),
 version INT NOT NULL DEFAULT 1, act_reference TEXT NOT NULL, source_reference TEXT NOT NULL,
 approved_by BIGINT REFERENCES users(id), approval_note TEXT, approved_at TIMESTAMPTZ,
 UNIQUE(financial_year,regime,version)
);
INSERT INTO hrms_payroll_tax_rules(financial_year,regime,act_reference,source_reference)
SELECT fy,regime,CASE WHEN fy='FY 2025-26' THEN 'Income-tax Act 1961, Finance Act 2025' ELSE 'Income-tax Act 2025, Finance Act 2026' END,
 'https://sansad.in/getFile/loksabhaquestions/annex/187/AU1546_FJ8593.pdf?source=pqals; https://www.incometaxindia.gov.in/documents/20117/15766092/FAQs-Budget-2026.pdf/ff3d0e10-88a0-b11f-3c27-b58375974227'
FROM unnest(ARRAY['FY 2025-26','FY 2026-27']) fy CROSS JOIN unnest(ARRAY['new_regime','old_regime']) regime
ON CONFLICT(financial_year,regime,version) DO NOTHING;
CREATE INDEX IF NOT EXISTS hrms_employee_tax_version_idx ON hrms_employee_tax_versions(employee_id,financial_year,id DESC);
ALTER TABLE salary_structures ADD COLUMN IF NOT EXISTS payroll_package JSONB;
ALTER TABLE payslips ADD COLUMN IF NOT EXISTS calculation_snapshot JSONB;
CREATE TABLE IF NOT EXISTS hrms_payslip_revisions (
 id BIGSERIAL PRIMARY KEY, payslip_id BIGINT NOT NULL REFERENCES payslips(id), original_record JSONB NOT NULL,
 original_lines JSONB NOT NULL, pdf_blob BYTEA, reason TEXT NOT NULL, revised_by BIGINT NOT NULL REFERENCES users(id), revised_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS hrms_payroll_batches (
 id BIGSERIAL PRIMARY KEY, month INT NOT NULL CHECK(month BETWEEN 1 AND 12), year INT NOT NULL CHECK(year BETWEEN 2000 AND 9999),
 actor_id BIGINT NOT NULL REFERENCES users(id), retry_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS hrms_payroll_batch_items (
 id BIGSERIAL PRIMARY KEY, batch_id BIGINT NOT NULL REFERENCES hrms_payroll_batches(id), employee_id BIGINT NOT NULL REFERENCES users(id),
 input JSONB NOT NULL, preview_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','success','failed')),
 attempts INT NOT NULL DEFAULT 0, payslip_id BIGINT REFERENCES payslips(id), error TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(batch_id,employee_id)
);
ALTER TABLE hrms_payroll_batch_items ADD COLUMN IF NOT EXISTS result_snapshot JSONB;
ALTER TABLE hrms_payroll_batch_items ADD COLUMN IF NOT EXISTS pdf_blob BYTEA;
CREATE OR REPLACE FUNCTION hrms_immutable_payroll_version() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Approved payroll versions and historical payslip revisions cannot be changed'; END $$;
DROP TRIGGER IF EXISTS immutable_payroll_policy ON hrms_payroll_policy_versions;
CREATE TRIGGER immutable_payroll_policy BEFORE UPDATE OR DELETE ON hrms_payroll_policy_versions FOR EACH ROW EXECUTE FUNCTION hrms_immutable_payroll_version();
DROP TRIGGER IF EXISTS immutable_employee_tax ON hrms_employee_tax_versions;
CREATE TRIGGER immutable_employee_tax BEFORE UPDATE OR DELETE ON hrms_employee_tax_versions FOR EACH ROW EXECUTE FUNCTION hrms_immutable_payroll_version();
DROP TRIGGER IF EXISTS immutable_payslip_revision ON hrms_payslip_revisions;
CREATE TRIGGER immutable_payslip_revision BEFORE UPDATE OR DELETE ON hrms_payslip_revisions FOR EACH ROW EXECUTE FUNCTION hrms_immutable_payroll_version();
CREATE OR REPLACE FUNCTION hrms_preserve_replaced_payslip() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.pdf_blob IS NOT NULL AND NEW.pdf_blob IS DISTINCT FROM OLD.pdf_blob AND NOT EXISTS(
  SELECT 1 FROM hrms_payslip_revisions r WHERE r.payslip_id=OLD.id AND r.pdf_blob=OLD.pdf_blob
 ) THEN
  INSERT INTO hrms_payslip_revisions(payslip_id,original_record,original_lines,pdf_blob,reason,revised_by)
  VALUES(OLD.id,to_jsonb(OLD)-'pdf_blob',COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM payslip_line_items l WHERE l.payslip_id=OLD.id),'[]'::jsonb),OLD.pdf_blob,'Previous issued PDF retained during regeneration',COALESCE(NEW.created_by_user_id,OLD.created_by_user_id));
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS preserve_replaced_payslip ON payslips;
CREATE TRIGGER preserve_replaced_payslip BEFORE UPDATE ON payslips FOR EACH ROW EXECUTE FUNCTION hrms_preserve_replaced_payslip();
CREATE OR REPLACE FUNCTION hrms_protect_approved_structure() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.payroll_package IS NOT NULL THEN RAISE EXCEPTION 'Approved CTC versions are immutable; save a new revision'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
DROP TRIGGER IF EXISTS protect_approved_ctc ON salary_structures;
CREATE TRIGGER protect_approved_ctc BEFORE UPDATE OR DELETE ON salary_structures FOR EACH ROW EXECUTE FUNCTION hrms_protect_approved_structure();
CREATE OR REPLACE FUNCTION hrms_serialise_payroll_period() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE m INT; y INT; runstatus TEXT;
BEGIN
 IF TG_OP='DELETE' THEN m:=OLD.month; y:=OLD.year; ELSE m:=NEW.month; y:=NEW.year; END IF;
 PERFORM pg_advisory_xact_lock(127934524,y*100+m);
 IF TG_TABLE_NAME='payslips' THEN
  SELECT status INTO runstatus FROM payroll_runs WHERE month=m AND year=y;
  IF runstatus IN ('approved','locked') THEN RAISE EXCEPTION 'Payroll period is approved or locked'; END IF;
 ELSE
  IF NEW.status IN ('approved','locked') AND NEW.approved_by_user_id IS NOT DISTINCT FROM NEW.generated_by_user_id THEN RAISE EXCEPTION 'Payroll generator cannot approve the same run'; END IF;
  IF NEW.status IN ('approved','locked') AND NEW.approved_by_user_id IS NULL THEN RAISE EXCEPTION 'A separate payroll approver is required'; END IF;
  IF NEW.status IN ('approved','locked') AND EXISTS(
   SELECT 1 FROM(SELECT DISTINCT ON(i.employee_id)i.status FROM hrms_payroll_batch_items i JOIN hrms_payroll_batches b ON b.id=i.batch_id WHERE b.month=m AND b.year=y ORDER BY i.employee_id,i.id DESC)t WHERE t.status<>'success'
  ) THEN RAISE EXCEPTION 'Complete or correct selected payroll items before approval'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
DROP TRIGGER IF EXISTS serialise_payslip_period ON payslips;
CREATE TRIGGER serialise_payslip_period BEFORE INSERT OR UPDATE OR DELETE ON payslips FOR EACH ROW EXECUTE FUNCTION hrms_serialise_payroll_period();
DROP TRIGGER IF EXISTS serialise_payroll_run ON payroll_runs;
CREATE TRIGGER serialise_payroll_run BEFORE INSERT OR UPDATE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION hrms_serialise_payroll_period();
CREATE OR REPLACE FUNCTION hrms_protect_tax_approval() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.approved_at IS NOT NULL THEN RAISE EXCEPTION 'Approved tax rules cannot be changed'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
DROP TRIGGER IF EXISTS immutable_tax_approval ON hrms_payroll_tax_rules;
CREATE TRIGGER immutable_tax_approval BEFORE UPDATE OR DELETE ON hrms_payroll_tax_rules FOR EACH ROW EXECUTE FUNCTION hrms_protect_tax_approval();
