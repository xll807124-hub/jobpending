DROP INDEX cards_deleted_expiry_idx;
ALTER TABLE deletion_events ADD CONSTRAINT deletion_events_card_id_fkey FOREIGN KEY(card_id) REFERENCES cards(id);
