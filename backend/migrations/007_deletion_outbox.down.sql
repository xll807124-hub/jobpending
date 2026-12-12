DROP TABLE outbox;
DROP TABLE deletion_events;
DROP FUNCTION forbid_outbox_payload_change();
DROP FUNCTION forbid_event_change();
DROP FUNCTION enforce_outbox_copy();
