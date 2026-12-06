CREATE TABLE IF NOT EXISTS hrms_payroll_company_facts (
 id BIGSERIAL PRIMARY KEY, facts JSONB NOT NULL, recorded_by BIGINT NOT NULL REFERENCES users(id),
 recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS hrms_salary_drafts (
 id BIGSERIAL PRIMARY KEY, employee_id BIGINT NOT NULL REFERENCES users(id), effective_month DATE NOT NULL,
 input JSONB NOT NULL, preview JSONB NOT NULL, created_by BIGINT NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS hrms_salary_drafts_employee_idx ON hrms_salary_drafts(employee_id,id DESC);
ALTER TABLE hrms_payroll_policy_versions ADD COLUMN IF NOT EXISTS setup_facts_id BIGINT REFERENCES hrms_payroll_company_facts(id);
ALTER TABLE hrms_employee_tax_versions ADD COLUMN IF NOT EXISTS setup_facts_id BIGINT REFERENCES hrms_payroll_company_facts(id);
ALTER TABLE hrms_employee_tax_versions ADD COLUMN IF NOT EXISTS simple_employee_facts JSONB;
CREATE UNIQUE INDEX IF NOT EXISTS hrms_simple_policy_month_idx ON hrms_payroll_policy_versions(setup_facts_id,effective_from) WHERE setup_facts_id IS NOT NULL;
DROP TRIGGER IF EXISTS immutable_company_facts ON hrms_payroll_company_facts;
CREATE TRIGGER immutable_company_facts BEFORE UPDATE OR DELETE ON hrms_payroll_company_facts FOR EACH ROW EXECUTE FUNCTION hrms_immutable_payroll_version();
DROP TRIGGER IF EXISTS immutable_salary_drafts ON hrms_salary_drafts;
CREATE TRIGGER immutable_salary_drafts BEFORE UPDATE OR DELETE ON hrms_salary_drafts FOR EACH ROW EXECUTE FUNCTION hrms_immutable_payroll_version();
