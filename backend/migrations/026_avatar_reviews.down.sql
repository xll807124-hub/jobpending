DELETE FROM operations o USING avatar_reviews r WHERE o.user_id=r.user_id AND o.id=r.operation_id;
DROP TABLE avatar_reviews;
ALTER TABLE users DROP CONSTRAINT users_avatar_review_image_check;
UPDATE users SET avatar_key=NULL WHERE avatar_key LIKE 'review:%';
ALTER TABLE users DROP COLUMN avatar_review_image;
