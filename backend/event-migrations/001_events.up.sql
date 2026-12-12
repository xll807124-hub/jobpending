CREATE TABLE independent_deletion_events (
  event_id uuid PRIMARY KEY,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  user_id uuid NOT NULL,
  card_id uuid NOT NULL,
  card_version integer NOT NULL CHECK (card_version > 0),
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX independent_events_card_version_idx ON independent_deletion_events(user_id,card_id,card_version);
CREATE FUNCTION forbid_independent_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'independent event is immutable';
END $$;
CREATE TRIGGER independent_event_immutable BEFORE UPDATE OR DELETE ON independent_deletion_events FOR EACH ROW EXECUTE FUNCTION forbid_independent_event_change();
