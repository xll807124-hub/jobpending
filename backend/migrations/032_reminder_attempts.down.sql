DROP INDEX IF EXISTS reminder_attempt_id_unique;
ALTER TABLE reminder_delivery_jobs DROP COLUMN IF EXISTS sent_at, DROP COLUMN IF EXISTS attempt_id;
