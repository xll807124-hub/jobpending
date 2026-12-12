ALTER TABLE avatar_reviews DROP CONSTRAINT avatar_reviews_media_check;
ALTER TABLE avatar_reviews ADD CONSTRAINT avatar_reviews_check CHECK ((image IS NULL) = (fetch_hash IS NULL));
ALTER TABLE avatar_reviews DROP COLUMN approved_at;
DROP TABLE avatar_oss_jobs;
