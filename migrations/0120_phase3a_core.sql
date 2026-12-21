CREATE TABLE IF NOT EXISTS ai_interview_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  default_interview_mode TEXT NOT NULL DEFAULT 'ADAPTIVE' CHECK (default_interview_mode IN ('ADAPTIVE', 'FIXED')),
  default_duration_minutes INTEGER NOT NULL DEFAULT 40 CHECK (default_duration_minutes BETWEEN 5 AND 180),
  default_question_count INTEGER NOT NULL DEFAULT 7 CHECK (default_question_count BETWEEN 1 AND 20),
  tab_switch_warning_limit INTEGER NOT NULL DEFAULT 3 CHECK (tab_switch_warning_limit BETWEEN 1 AND 50),
  look_away_warning_limit INTEGER NOT NULL DEFAULT 5 CHECK (look_away_warning_limit BETWEEN 1 AND 50),
  video_retention_count INTEGER NOT NULL DEFAULT 3 CHECK (video_retention_count BETWEEN 0 AND 100),
  adaptive_coverage TEXT NOT NULL DEFAULT '60% mandatory · 25% projects · 15% scenarios',
  difficulty_progression TEXT NOT NULL DEFAULT 'Two strong raises depth · two weak lowers depth',
  updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ai_interview_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;
