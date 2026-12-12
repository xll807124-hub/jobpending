CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wechat_openid text UNIQUE,
  test_identity text UNIQUE CHECK (test_identity IN ('test_a', 'test_b')),
  display_name varchar(80) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_identity_check CHECK (wechat_openid IS NOT NULL OR test_identity IS NOT NULL)
);
CREATE TABLE cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  title varchar(120) NOT NULL CHECK (length(btrim(title)) > 0),
  source varchar(80) NOT NULL CHECK (length(btrim(source)) > 0),
  company varchar(120), role varchar(120), url varchar(2048),
  discovered_on date NOT NULL, applied_on date,
  location varchar(120), salary varchar(120), resume_version varchar(120),
  material varchar(5000), note varchar(5000),
  status text NOT NULL DEFAULT 'pending_application' CHECK (status IN ('pending_application','applied','contacting','interviewing','offer','closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cards_user_created_idx ON cards(user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX cards_user_status_idx ON cards(user_id, status) WHERE deleted_at IS NULL;
CREATE TABLE card_status_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  card_id uuid NOT NULL REFERENCES cards(id),
  from_status text, to_status text NOT NULL,
  source text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX card_status_events_card_idx ON card_status_events(user_id, card_id, occurred_at DESC, id DESC);
CREATE TABLE operations (
  user_id uuid NOT NULL REFERENCES users(id),
  id uuid NOT NULL,
  method text NOT NULL, path text NOT NULL,
  request_hash char(64) NOT NULL,
  condition_version integer,
  status text NOT NULL CHECK (status IN ('processing','completed','attention_required','recovery_blocked')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  retain_until timestamptz NOT NULL DEFAULT (now() + interval '45 days'),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX operations_retention_idx ON operations(retain_until);
