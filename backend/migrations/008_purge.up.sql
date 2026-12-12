ALTER TABLE deletion_events DROP CONSTRAINT deletion_events_card_id_fkey;
CREATE INDEX cards_deleted_expiry_idx ON cards(deleted_at,id) WHERE deleted_at IS NOT NULL;
