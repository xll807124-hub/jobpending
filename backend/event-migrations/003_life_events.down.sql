DROP TRIGGER IF EXISTS independent_life_event_immutable ON independent_life_deletion_events;
DROP FUNCTION IF EXISTS forbid_independent_life_event_change();
DROP TABLE IF EXISTS independent_life_deletion_events;
