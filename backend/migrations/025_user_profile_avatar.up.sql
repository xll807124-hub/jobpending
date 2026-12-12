ALTER TABLE users ADD COLUMN avatar_key text;
ALTER TABLE users ADD COLUMN deleted_at timestamptz;
ALTER TABLE users DROP CONSTRAINT users_identity_check;
ALTER TABLE users ADD CONSTRAINT users_identity_check CHECK (
  deleted_at IS NOT NULL OR wechat_openid IS NOT NULL OR test_identity IS NOT NULL
);
CREATE INDEX users_active_openid_idx ON users(wechat_openid) WHERE deleted_at IS NULL AND wechat_openid IS NOT NULL;
CREATE INDEX users_active_test_idx ON users(test_identity) WHERE deleted_at IS NULL AND test_identity IS NOT NULL;
