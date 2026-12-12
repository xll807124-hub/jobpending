CREATE TABLE reminder_delivery_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('daily','before_start')),
  business_day date,
  plan_id uuid REFERENCES life_plans(id),
  starts_at timestamptz,
  subscription_id uuid REFERENCES reminder_subscriptions(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','sending','sent','skipped','retry_wait','delivery_unknown','invalid')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  not_before timestamptz,
  claimed_until timestamptz,
  claim_token uuid,
  request_started_at timestamptz,
  last_wechat_errcode integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reminder_job_target CHECK (
    (kind='daily' AND business_day IS NOT NULL AND plan_id IS NULL AND starts_at IS NULL) OR
    (kind='before_start' AND business_day IS NULL AND plan_id IS NOT NULL AND starts_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX reminder_daily_job_once ON reminder_delivery_jobs(user_id,business_day) WHERE kind='daily';
CREATE UNIQUE INDEX reminder_plan_job_once ON reminder_delivery_jobs(user_id,plan_id,starts_at) WHERE kind='before_start';
CREATE INDEX reminder_jobs_pending_idx ON reminder_delivery_jobs(not_before,created_at,id) WHERE status IN ('pending','retry_wait');
CREATE UNIQUE INDEX reminder_one_active_job_per_subscription ON reminder_delivery_jobs(subscription_id)
  WHERE subscription_id IS NOT NULL AND status IN ('claimed','sending','retry_wait','delivery_unknown');
