DROP INDEX IF EXISTS users_active_test_idx;
DROP INDEX IF EXISTS users_active_openid_idx;
UPDATE users
SET wechat_openid = COALESCE(wechat_openid, 'cancelled-' || id::text)
WHERE deleted_at IS NOT NULL AND wechat_openid IS NULL AND test_identity IS NULL;
ALTER TABLE users DROP CONSTRAINT users_identity_check;
ALTER TABLE users ADD CONSTRAINT users_identity_check CHECK (
  wechat_openid IS NOT NULL OR test_identity IS NOT NULL
);
ALTER TABLE users DROP COLUMN avatar_key;
ALTER TABLE users DROP COLUMN deleted_at;
