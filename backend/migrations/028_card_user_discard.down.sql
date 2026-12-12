ALTER TABLE deletion_events DROP CONSTRAINT deletion_events_event_type_check;
ALTER TABLE deletion_events
  ADD CONSTRAINT deletion_events_event_type_check
  CHECK (event_type IN ('deleted','restored','purged'));

DROP INDEX IF EXISTS cards_user_discarded_idx;
ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_user_discarded_requires_deleted;
ALTER TABLE cards
  DROP COLUMN IF EXISTS user_discard_operation_id,
  DROP COLUMN IF EXISTS user_discarded_at;
