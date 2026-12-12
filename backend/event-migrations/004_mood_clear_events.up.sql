CREATE TABLE independent_mood_clear_events (
  event_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  day date NOT NULL,
  version integer NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL
);
CREATE INDEX independent_mood_clear_day_idx ON independent_mood_clear_events(user_id, day, version);
