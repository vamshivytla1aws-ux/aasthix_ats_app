ALTER TABLE hrms_salary_templates DROP CONSTRAINT IF EXISTS hrms_salary_templates_input_basis_check;
ALTER TABLE hrms_salary_templates ADD CONSTRAINT hrms_salary_templates_input_basis_check
 CHECK(input_basis IN ('annual_ctc','monthly_ctc','monthly_gross','monthly_net'));
INSERT INTO hrms_salary_templates(name,input_basis,amount)
 VALUES('Monthly take-home 15000','monthly_net',15000)
 ON CONFLICT(name,version) DO NOTHING;
