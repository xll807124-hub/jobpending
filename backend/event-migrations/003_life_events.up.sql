CREATE TABLE independent_life_deletion_events (
  event_id uuid PRIMARY KEY,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  user_id uuid NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  resource_version integer NOT NULL CHECK (resource_version > 0),
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX independent_life_events_resource_idx ON independent_life_deletion_events(user_id, resource_type, resource_id, resource_version);
CREATE FUNCTION forbid_independent_life_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'independent life event is immutable';
END $$;
CREATE TRIGGER independent_life_event_immutable BEFORE UPDATE OR DELETE ON independent_life_deletion_events FOR EACH ROW EXECUTE FUNCTION forbid_independent_life_event_change();
