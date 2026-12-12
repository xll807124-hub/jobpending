DROP INDEX IF EXISTS life_plans_interview_review_uidx;
ALTER TABLE life_plans DROP CONSTRAINT IF EXISTS life_plans_interview_review_fk;
DROP TABLE IF EXISTS skill_goals;
DROP TABLE IF EXISTS career_stories;
DROP TABLE IF EXISTS interview_reviews;
DROP TABLE IF EXISTS weekly_learning;
