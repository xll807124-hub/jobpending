ALTER TABLE cards
  ADD COLUMN user_discarded_at timestamptz,
  ADD COLUMN user_discard_operation_id uuid;
ALTER TABLE cards
  ADD CONSTRAINT cards_user_discarded_requires_deleted
  CHECK (user_discarded_at IS NULL OR deleted_at IS NOT NULL);
CREATE INDEX cards_user_discarded_idx ON cards(user_id, user_discarded_at DESC, id DESC)
  WHERE deleted_at IS NOT NULL AND user_discarded_at IS NOT NULL;

ALTER TABLE deletion_events DROP CONSTRAINT deletion_events_event_type_check;
ALTER TABLE deletion_events
  ADD CONSTRAINT deletion_events_event_type_check
  CHECK (event_type IN ('deleted','restored','purged','user_discarded'));
