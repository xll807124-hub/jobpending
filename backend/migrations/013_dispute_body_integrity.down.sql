ALTER TABLE recovery_cases DROP COLUMN recovery_blocked;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM recovery_disputes WHERE reason IS NULL) THEN
    RAISE EXCEPTION 'cannot roll back dispute body integrity while original reason is missing';
  END IF;
END $$;
ALTER TABLE recovery_disputes ALTER COLUMN reason SET NOT NULL;
ALTER TABLE recovery_disputes DROP COLUMN body_recovered;
