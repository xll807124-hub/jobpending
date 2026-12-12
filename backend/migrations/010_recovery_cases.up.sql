CREATE TABLE recovery_cases (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  card_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('investigating','recovered','unrecoverable','disputed','reviewing','closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX recovery_cases_user_idx ON recovery_cases(user_id,created_at DESC,id);
CREATE TABLE recovery_holds (
  card_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  case_id uuid NOT NULL REFERENCES recovery_cases(id),
  hold_started_at timestamptz NOT NULL,
  hold_ended_at timestamptz,
  original_expires_at timestamptz NOT NULL,
  effective_expires_at timestamptz NOT NULL,
  resolution text CHECK (resolution IN ('recovered','unrecoverable')),
  notice_at timestamptz,
  dispute_opened_at timestamptz,
  dispute_deadline_at timestamptz,
  CHECK (hold_ended_at IS NULL OR hold_ended_at >= hold_started_at)
);
CREATE INDEX recovery_holds_active_idx ON recovery_holds(user_id,card_id) WHERE hold_ended_at IS NULL;
CREATE TABLE account_notices (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  case_id uuid NOT NULL REFERENCES recovery_cases(id),
  notice_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  summary text NOT NULL
);
CREATE INDEX account_notices_user_idx ON account_notices(user_id,created_at DESC,id);
CREATE TABLE recovery_case_events (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES recovery_cases(id),
  case_version integer NOT NULL CHECK (case_version > 0),
  user_id uuid NOT NULL REFERENCES users(id),
  card_id uuid NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  integrity_key_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(case_id,case_version)
);
CREATE TABLE recovery_case_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE REFERENCES recovery_case_events(id),
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  event_hmac char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code text
);
CREATE INDEX recovery_case_outbox_pending_idx ON recovery_case_outbox(next_attempt_at,id) WHERE delivered_at IS NULL;
CREATE FUNCTION guard_case_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source recovery_case_events%ROWTYPE;
BEGIN
  SELECT * INTO source FROM recovery_case_events WHERE id=NEW.event_id;
  IF NOT FOUND OR NEW.payload<>source.payload OR NEW.payload_hash<>source.payload_hash OR NEW.event_hmac<>source.event_hmac THEN
    RAISE EXCEPTION 'case outbox payload does not match event';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER case_outbox_copy_guard BEFORE INSERT ON recovery_case_outbox FOR EACH ROW EXECUTE FUNCTION guard_case_outbox();
CREATE FUNCTION forbid_case_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'recovery case event is immutable';
END $$;
CREATE TRIGGER case_event_immutable BEFORE UPDATE OR DELETE ON recovery_case_events FOR EACH ROW EXECUTE FUNCTION forbid_case_event_change();
CREATE FUNCTION forbid_case_outbox_payload_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.event_id<>OLD.event_id OR NEW.payload<>OLD.payload OR NEW.payload_hash<>OLD.payload_hash OR NEW.event_hmac<>OLD.event_hmac THEN
    RAISE EXCEPTION 'recovery case outbox payload is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER case_outbox_payload_immutable BEFORE UPDATE ON recovery_case_outbox FOR EACH ROW EXECUTE FUNCTION forbid_case_outbox_payload_change();
