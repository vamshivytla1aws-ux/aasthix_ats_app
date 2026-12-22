-- Allow a dedicated optional "hourly" destination group for 9 AM - 9 PM IST Sheet updates.

ALTER TABLE recruitment_report_targets
  DROP CONSTRAINT IF EXISTS recruitment_report_targets_audience_check;

ALTER TABLE recruitment_report_targets
  ADD CONSTRAINT recruitment_report_targets_audience_check
  CHECK (audience IN ('management', 'recruiting', 'hourly'));
