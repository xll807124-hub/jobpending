CREATE TABLE independent_recovery_case_events (
  event_id uuid PRIMARY KEY,
  case_id uuid NOT NULL,
  case_version integer NOT NULL CHECK (case_version > 0),
  user_id uuid NOT NULL,
  card_id uuid NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(case_id,case_version)
);
CREATE FUNCTION forbid_independent_case_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'independent recovery case event is immutable';
END $$;
CREATE TRIGGER independent_case_event_immutable BEFORE UPDATE OR DELETE ON independent_recovery_case_events FOR EACH ROW EXECUTE FUNCTION forbid_independent_case_event_change();
