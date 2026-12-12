-- CLOUD-06 dependency: keep recent habit check days (rolling 7-day window for API).
CREATE TABLE habit_checks (
  habit_id uuid NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (habit_id, day)
);
CREATE INDEX habit_checks_user_day_idx ON habit_checks(user_id, day DESC);
CREATE INDEX habit_checks_habit_day_idx ON habit_checks(habit_id, day DESC);

INSERT INTO habit_checks(habit_id, user_id, day)
SELECT id, user_id, last_checked_day
FROM habits
WHERE last_checked_day IS NOT NULL
ON CONFLICT DO NOTHING;
