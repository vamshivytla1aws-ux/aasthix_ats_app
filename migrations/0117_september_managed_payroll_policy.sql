-- September was omitted by a company-wide PF gate, including PF-excluded staff.
-- Restore only missing simplified-workflow policies using the same confirmed
-- company version and its October rules. PF transition approval remains false;
-- loadCtcContext still blocks September payroll for PF-covered employees.
WITH inserted AS (
  INSERT INTO hrms_payroll_policy_versions
    (name,state_code,wage_category,effective_from,effective_to,rules,
     source_references,approved_by,setup_facts_id)
  SELECT 'Managed Telangana rules 2026-09',p.state_code,p.wage_category,
    DATE '2026-09-01',DATE '2026-09-30',
    p.rules || '{"transitionApproved":false}'::jsonb,
    p.source_references || ' September coverage restored from the same confirmed company settings; PF transition remains unapproved.',
    p.approved_by,p.setup_facts_id
  FROM hrms_payroll_company_facts f
  JOIN LATERAL (
    SELECT v.* FROM hrms_payroll_policy_versions v
    WHERE v.setup_facts_id=f.id AND v.effective_from=DATE '2026-10-01'
      AND v.rules->>'minimumWageCheck'='not_performed'
    ORDER BY v.id DESC LIMIT 1
  ) p ON true
  WHERE f.facts->>'salaryWorkflowVersion'='2'
    AND NOT EXISTS (
      SELECT 1 FROM hrms_payroll_policy_versions existing
      WHERE existing.setup_facts_id=f.id
        AND existing.effective_from=DATE '2026-09-01'
    )
  ON CONFLICT DO NOTHING
  RETURNING id,approved_by,setup_facts_id
)
INSERT INTO app_audit_events(actor_user_id,action,metadata)
SELECT approved_by,'hrms.payroll.september_policy_restored',
  jsonb_build_object('policyId',id,'companyFactsId',setup_facts_id,
    'migration','0117','month','2026-09','transitionApproved',false)
FROM inserted;
