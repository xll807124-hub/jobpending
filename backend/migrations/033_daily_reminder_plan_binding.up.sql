ALTER TABLE reminder_subscriptions DROP CONSTRAINT reminder_subscription_shape;
ALTER TABLE reminder_subscriptions ADD CONSTRAINT reminder_subscription_shape CHECK (
  (kind='daily' AND status NOT IN ('unbound','reserved')) OR
  (kind='before_start' AND ((plan_id IS NULL AND status IN ('unbound','invalid')) OR (plan_id IS NOT NULL AND status NOT IN ('available','unbound'))))
);
CREATE UNIQUE INDEX reminder_one_daily_plan_credit ON reminder_subscriptions(plan_id)
  WHERE kind='daily' AND plan_id IS NOT NULL AND status IN ('available','delivery_unknown');

ALTER TABLE reminder_delivery_jobs DROP CONSTRAINT reminder_job_target;
ALTER TABLE reminder_delivery_jobs ADD CONSTRAINT reminder_job_target CHECK (
  (kind='daily' AND business_day IS NOT NULL AND starts_at IS NULL) OR
  (kind='before_start' AND business_day IS NULL AND plan_id IS NOT NULL AND starts_at IS NOT NULL)
);
DROP INDEX reminder_daily_job_once;
CREATE UNIQUE INDEX reminder_daily_job_once ON reminder_delivery_jobs(user_id,plan_id,business_day)
  WHERE kind='daily' AND plan_id IS NOT NULL;
CREATE UNIQUE INDEX reminder_daily_legacy_job_once ON reminder_delivery_jobs(user_id,business_day)
  WHERE kind='daily' AND plan_id IS NULL;
UPDATE reminder_delivery_jobs SET status='invalid',updated_at=now()
  WHERE kind='daily' AND plan_id IS NULL AND status IN ('pending','retry_wait');
