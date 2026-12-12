-- Do not silently merge existing habits or discard their check histories.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM habits WHERE deleted_at IS NULL
    GROUP BY user_id, btrim(title) HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Active duplicate habit titles require owner review before migration'
      USING ERRCODE = '23514';
  END IF;
END $$;

CREATE UNIQUE INDEX habits_user_active_title_unique
  ON habits(user_id, btrim(title)) WHERE deleted_at IS NULL;
