DROP TRIGGER IF EXISTS life_plan_important_limit_guard ON life_plans;
DROP FUNCTION IF EXISTS enforce_life_plan_important_limit();
ALTER TABLE life_plans DROP CONSTRAINT IF EXISTS life_plan_time_minute;
ALTER TABLE life_plans DROP COLUMN IF EXISTS important, DROP COLUMN IF EXISTS time;
