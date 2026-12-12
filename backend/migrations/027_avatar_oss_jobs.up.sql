CREATE TABLE avatar_oss_jobs (
  user_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('upload','delete')),
  object_key text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','leased','done')),
  attempts integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  deadline_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,operation_id,kind,object_key),
  FOREIGN KEY (user_id,operation_id) REFERENCES operations(user_id,id) ON DELETE CASCADE
);
CREATE INDEX avatar_oss_jobs_pending ON avatar_oss_jobs(state,lease_until,created_at) WHERE state <> 'done';
ALTER TABLE avatar_reviews ADD COLUMN approved_at timestamptz;
ALTER TABLE avatar_reviews DROP CONSTRAINT avatar_reviews_check;
ALTER TABLE avatar_reviews ADD CONSTRAINT avatar_reviews_media_check CHECK (
  (image IS NULL AND fetch_hash IS NULL) OR
  (image IS NOT NULL AND (fetch_hash IS NOT NULL OR approved_at IS NOT NULL))
);
