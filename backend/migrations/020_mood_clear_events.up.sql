CREATE TABLE mood_clear_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  day date NOT NULL,
  version integer NOT NULL CHECK (version > 1),
  operation_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  key_version text NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  UNIQUE (user_id, operation_id)
);
CREATE INDEX mood_clear_events_day_idx ON mood_clear_events(user_id, day, version);
CREATE TABLE mood_clear_outbox (
  event_id uuid PRIMARY KEY REFERENCES mood_clear_events(id),
  delivered_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code text
);
