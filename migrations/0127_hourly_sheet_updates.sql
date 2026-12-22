-- Hourly Google Sheet updates (09:00 AM - 09:00 PM IST, Mon-Fri only by default)

CREATE TABLE IF NOT EXISTS recruitment_hourly_schedule (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  start_hour INTEGER NOT NULL DEFAULT 9 CHECK (start_hour BETWEEN 0 AND 23),
  end_hour INTEGER NOT NULL DEFAULT 21 CHECK (end_hour BETWEEN 0 AND 23 AND end_hour >= start_hour),
  weekdays_only BOOLEAN NOT NULL DEFAULT TRUE,
  skip_if_no_change BOOLEAN NOT NULL DEFAULT TRUE,
  send_to_recruiting BOOLEAN NOT NULL DEFAULT TRUE,
  include_ats_delta BOOLEAN NOT NULL DEFAULT FALSE,
  excluded_dates TEXT[] NOT NULL DEFAULT '{}'::text[],
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO recruitment_hourly_schedule (id, enabled, start_hour, end_hour, weekdays_only, skip_if_no_change, send_to_recruiting, include_ats_delta)
VALUES (1, TRUE, 9, 21, TRUE, TRUE, TRUE, FALSE)
ON CONFLICT (id) DO NOTHING;

-- Supersede legacy two-hour pulses and align EOD to 21:00 so there are no duplicate messages.
UPDATE recruitment_report_schedule SET enabled = FALSE WHERE slot_key IN ('pulse-1','pulse-2','pulse-3','pulse-4');
UPDATE recruitment_report_schedule SET local_time = '21:00' WHERE slot_key = 'eod';
