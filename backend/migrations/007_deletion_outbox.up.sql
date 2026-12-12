CREATE TABLE deletion_events (
  id uuid PRIMARY KEY,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  user_id uuid NOT NULL REFERENCES users(id),
  card_id uuid NOT NULL REFERENCES cards(id),
  event_type text NOT NULL CHECK (event_type IN ('deleted','restored','purged')),
  occurred_at timestamptz NOT NULL,
  operation_id uuid NOT NULL,
  card_version integer NOT NULL CHECK (card_version > 0),
  deleted_at timestamptz,
  restore_expires_at timestamptz,
  request_hash char(64) NOT NULL,
  affected_action_snapshot jsonb NOT NULL,
  history_counts jsonb NOT NULL,
  pre_state_fingerprint char(64) NOT NULL,
  post_state_fingerprint char(64) NOT NULL,
  integrity_key_version text NOT NULL,
  operation_result jsonb NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, operation_id, event_type)
);
CREATE INDEX deletion_events_card_version_idx ON deletion_events(user_id,card_id,card_version);
CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE REFERENCES deletion_events(id),
  schema_version integer NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code text
);
CREATE INDEX outbox_pending_idx ON outbox(next_attempt_at,id) WHERE delivered_at IS NULL;
CREATE FUNCTION enforce_outbox_copy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source deletion_events%ROWTYPE;
BEGIN
  SELECT * INTO source FROM deletion_events WHERE id=NEW.event_id;
  IF NOT FOUND OR NEW.schema_version<>source.schema_version OR NEW.payload<>source.payload
    OR NEW.payload_hash<>source.payload_hash OR NEW.event_hmac<>source.event_hmac THEN
    RAISE EXCEPTION 'outbox payload does not match deletion event';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outbox_copy_guard BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION enforce_outbox_copy();
CREATE FUNCTION forbid_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'event payload is immutable';
END $$;
CREATE TRIGGER deletion_event_immutable BEFORE UPDATE OR DELETE ON deletion_events FOR EACH ROW EXECUTE FUNCTION forbid_event_change();
CREATE FUNCTION forbid_outbox_payload_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.event_id<>OLD.event_id OR NEW.schema_version<>OLD.schema_version OR NEW.payload<>OLD.payload
    OR NEW.payload_hash<>OLD.payload_hash OR NEW.event_hmac<>OLD.event_hmac THEN
    RAISE EXCEPTION 'outbox payload is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outbox_payload_immutable BEFORE UPDATE ON outbox FOR EACH ROW EXECUTE FUNCTION forbid_outbox_payload_change();
