-- Interviews module reliability: persist duration minutes + targeted indexes (idempotent)

ALTER TABLE applications
  ADD COLUMN IF NOT EXISTS interview_duration_minutes INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'applications_interview_duration_minutes_check'
  ) THEN
    ALTER TABLE applications
      ADD CONSTRAINT applications_interview_duration_minutes_check
      CHECK (interview_duration_minutes IS NULL OR interview_duration_minutes BETWEEN 15 AND 240);
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.interview_scorecards') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS interview_scorecards_interviewer_user_idx ON interview_scorecards (interviewer_user_id)';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS applications_interview_overview_idx
  ON applications (stage, interview_datetime)
  WHERE stage = 'Interview'
     OR (stage IN ('Selected', 'Rejected') AND interview_datetime IS NOT NULL);
