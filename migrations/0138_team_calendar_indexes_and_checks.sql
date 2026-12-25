-- Team Calendar performance indexes & safe CHECK constraints (additive & idempotent).
-- Safe for existing production data: uses to_regclass/pg_constraint guards and NOT VALID checks.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.team_calendar_events') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_team_calendar_events_status_start_at
      ON team_calendar_events (status, start_at);

    CREATE INDEX IF NOT EXISTS idx_team_calendar_events_creator_start_idx
      ON team_calendar_events (created_by_user_id, start_at DESC)
      WHERE created_by_user_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_team_calendar_events_updated_by_idx
      ON team_calendar_events (updated_by_user_id)
      WHERE updated_by_user_id IS NOT NULL;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'team_calendar_events_time_order_chk'
        AND conrelid = 'public.team_calendar_events'::regclass
    ) THEN
      ALTER TABLE team_calendar_events
        ADD CONSTRAINT team_calendar_events_time_order_chk
        CHECK (end_at > start_at) NOT VALID;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'team_calendar_events_recurrence_until_chk'
        AND conrelid = 'public.team_calendar_events'::regclass
    ) THEN
      ALTER TABLE team_calendar_events
        ADD CONSTRAINT team_calendar_events_recurrence_until_chk
        CHECK (recurrence = 'none' OR recurrence_until IS NOT NULL) NOT VALID;
    END IF;
  END IF;
END $$;

COMMIT;
