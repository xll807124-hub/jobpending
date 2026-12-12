ALTER TABLE exports ADD COLUMN file_deleted_at timestamptz;
DROP INDEX exports_expiry_idx;
CREATE INDEX exports_expiry_idx ON exports(expires_at) WHERE file_deleted_at IS NULL;
