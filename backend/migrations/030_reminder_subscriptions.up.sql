CREATE TABLE reminder_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  today boolean NOT NULL DEFAULT true,
  followups boolean NOT NULL DEFAULT true,
  before_start boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reminder_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  client_request_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('daily','before_start')),
  template_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('available','unbound','reserved','consumed','invalid','delivery_unknown')),
  plan_id uuid REFERENCES life_plans(id),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,client_request_id),
  CONSTRAINT reminder_subscription_shape CHECK (
    (kind='daily' AND plan_id IS NULL AND status<>'unbound' AND status<>'reserved') OR
    (kind='before_start' AND ((plan_id IS NULL AND status IN ('unbound','invalid')) OR (plan_id IS NOT NULL AND status NOT IN ('available','unbound'))))
  )
);
CREATE INDEX reminder_subscriptions_user_status_idx ON reminder_subscriptions(user_id,kind,status,created_at);
CREATE UNIQUE INDEX reminder_one_plan_reservation ON reminder_subscriptions(plan_id)
  WHERE plan_id IS NOT NULL AND status IN ('reserved','delivery_unknown');
