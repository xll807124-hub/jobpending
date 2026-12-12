ALTER TABLE recovery_disputes ADD COLUMN body_recovered boolean NOT NULL DEFAULT true;
ALTER TABLE recovery_disputes ALTER COLUMN reason DROP NOT NULL;
ALTER TABLE recovery_cases ADD COLUMN recovery_blocked boolean NOT NULL DEFAULT false;
