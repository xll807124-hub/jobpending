ALTER TABLE moods
  ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS credit text NOT NULL DEFAULT '';

ALTER TABLE moods
  DROP CONSTRAINT IF EXISTS moods_note_len_chk,
  DROP CONSTRAINT IF EXISTS moods_credit_len_chk;

ALTER TABLE moods
  ADD CONSTRAINT moods_note_len_chk CHECK (char_length(note) <= 2000),
  ADD CONSTRAINT moods_credit_len_chk CHECK (char_length(credit) <= 1000);
