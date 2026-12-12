DROP TRIGGER IF EXISTS life_outbox_payload_immutable ON life_outbox;
DROP TRIGGER IF EXISTS life_deletion_event_immutable ON life_deletion_events;
DROP TRIGGER IF EXISTS life_outbox_copy_guard ON life_outbox;
DROP FUNCTION IF EXISTS forbid_life_outbox_payload_change();
DROP FUNCTION IF EXISTS forbid_life_event_change();
DROP FUNCTION IF EXISTS enforce_life_outbox_copy();
DROP TABLE IF EXISTS life_outbox;
DROP TABLE IF EXISTS life_deletion_events;
