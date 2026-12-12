CREATE TABLE life_deletion_events (
  id uuid PRIMARY KEY,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  user_id uuid NOT NULL REFERENCES users(id),
  resource_type text NOT NULL CHECK (resource_type IN ('life_plan','habit','interview_review','career_story','skill_goal')),
  resource_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('deleted','purged')),
  occurred_at timestamptz NOT NULL,
  operation_id uuid NOT NULL,
  resource_version integer NOT NULL CHECK (resource_version > 0),
  deleted_at timestamptz NOT NULL,
  restore_expires_at timestamptz,
  request_hash char(64) NOT NULL,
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
CREATE INDEX life_deletion_events_resource_idx ON life_deletion_events(user_id, resource_type, resource_id, resource_version);

CREATE TABLE life_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE REFERENCES life_deletion_events(id),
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
CREATE INDEX life_outbox_pending_idx ON life_outbox(next_attempt_at, id) WHERE delivered_at IS NULL;

CREATE FUNCTION enforce_life_outbox_copy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source life_deletion_events%ROWTYPE;
BEGIN
  SELECT * INTO source FROM life_deletion_events WHERE id=NEW.event_id;
  IF NOT FOUND OR NEW.schema_version<>source.schema_version OR NEW.payload<>source.payload
    OR NEW.payload_hash<>source.payload_hash OR NEW.event_hmac<>source.event_hmac THEN
    RAISE EXCEPTION 'life outbox payload does not match deletion event';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER life_outbox_copy_guard BEFORE INSERT ON life_outbox FOR EACH ROW EXECUTE FUNCTION enforce_life_outbox_copy();

CREATE FUNCTION forbid_life_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'life event payload is immutable';
END $$;
CREATE TRIGGER life_deletion_event_immutable BEFORE UPDATE OR DELETE ON life_deletion_events FOR EACH ROW EXECUTE FUNCTION forbid_life_event_change();

CREATE FUNCTION forbid_life_outbox_payload_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.event_id<>OLD.event_id OR NEW.schema_version<>OLD.schema_version OR NEW.payload<>OLD.payload
    OR NEW.payload_hash<>OLD.payload_hash OR NEW.event_hmac<>OLD.event_hmac THEN
    RAISE EXCEPTION 'life outbox payload is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER life_outbox_payload_immutable BEFORE UPDATE ON life_outbox FOR EACH ROW EXECUTE FUNCTION forbid_life_outbox_payload_change();
