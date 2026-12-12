ALTER TABLE users ADD COLUMN avatar_review_image bytea;
ALTER TABLE users ADD CONSTRAINT users_avatar_review_image_check CHECK (
  (avatar_key IS NOT NULL AND avatar_key LIKE 'review:%') = (avatar_review_image IS NOT NULL)
);

CREATE TABLE avatar_reviews (
  user_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  app_id text NOT NULL,
  trace_id text,
  fetch_hash text UNIQUE,
  image bytea,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, operation_id),
  FOREIGN KEY (user_id, operation_id) REFERENCES operations(user_id,id) ON DELETE CASCADE,
  UNIQUE (app_id,trace_id),
  CHECK ((image IS NULL) = (fetch_hash IS NULL))
);

CREATE UNIQUE INDEX avatar_reviews_current ON avatar_reviews(user_id) WHERE image IS NOT NULL;
CREATE INDEX avatar_reviews_expiry ON avatar_reviews(expires_at) WHERE image IS NOT NULL;
