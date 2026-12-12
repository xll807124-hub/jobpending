ALTER TABLE life_plans ADD COLUMN time time(0), ADD COLUMN important boolean NOT NULL DEFAULT false;

ALTER TABLE life_plans ADD CONSTRAINT life_plan_time_minute CHECK (time IS NULL OR EXTRACT(SECOND FROM time) = 0);

CREATE FUNCTION enforce_life_plan_important_limit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE existing_count integer;
BEGIN
  IF NEW.important AND NEW.deleted_at IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text || ':' || NEW.day::text, 10010));
    SELECT count(*) INTO existing_count FROM life_plans
      WHERE user_id=NEW.user_id AND day=NEW.day AND important AND deleted_at IS NULL AND id<>NEW.id;
    IF existing_count >= 3 THEN
      RAISE EXCEPTION 'important life plan limit exceeded' USING ERRCODE='23514', CONSTRAINT='life_plan_important_limit';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER life_plan_important_limit_guard BEFORE INSERT OR UPDATE OF day,important,deleted_at ON life_plans
FOR EACH ROW EXECUTE FUNCTION enforce_life_plan_important_limit();
