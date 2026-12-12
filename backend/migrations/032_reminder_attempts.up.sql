ALTER TABLE reminder_delivery_jobs
  ADD COLUMN attempt_id uuid,
  ADD COLUMN sent_at timestamptz;
CREATE UNIQUE INDEX reminder_attempt_id_unique ON reminder_delivery_jobs(attempt_id) WHERE attempt_id IS NOT NULL;
