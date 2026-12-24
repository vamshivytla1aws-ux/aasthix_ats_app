-- Dashboard & worklist performance indexes + remove duplicate interview datetime index (idempotent)

DROP INDEX IF EXISTS applications_interview_datetime_idx2;

CREATE INDEX IF NOT EXISTS applications_active_interview_dt_idx
  ON applications (interview_datetime)
  WHERE stage = 'Interview'
    AND interview_scheduled = TRUE
    AND interview_datetime IS NOT NULL
    AND COALESCE(interview_substatus, 'scheduled') = 'scheduled'
    AND COALESCE(interview_no_show, FALSE) = FALSE;

CREATE INDEX IF NOT EXISTS applications_open_updated_at_idx
  ON applications (updated_at)
  WHERE stage NOT IN ('Selected', 'Rejected', 'Screening Failed');
