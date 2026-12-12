DROP INDEX exports_expiry_idx;
CREATE INDEX exports_expiry_idx ON exports(expires_at);
ALTER TABLE exports DROP COLUMN file_deleted_at;
