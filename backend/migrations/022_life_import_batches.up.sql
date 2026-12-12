CREATE TABLE life_import_batches (
  user_id uuid NOT NULL REFERENCES users(id),
  batch_id uuid NOT NULL,
  request_hash char(64) NOT NULL,
  preview jsonb NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  PRIMARY KEY (user_id, batch_id)
);

CREATE TABLE life_import_sources (
  user_id uuid NOT NULL REFERENCES users(id),
  record_type text NOT NULL CHECK (record_type IN ('life_plan','habit','weekly_learning','career_story','skill_goal')),
  source_fingerprint varchar(128) NOT NULL,
  resource_id text NOT NULL,
  batch_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, record_type, source_fingerprint),
  FOREIGN KEY (user_id, batch_id) REFERENCES life_import_batches(user_id, batch_id)
);
