CREATE TABLE actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  card_id uuid NOT NULL REFERENCES cards(id),
  content varchar(500) NOT NULL CHECK (length(btrim(content)) > 0),
  due_on date NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','completed','ended')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  completed_at timestamptz,
  ended_at timestamptz,
  end_reason varchar(500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX actions_one_pending_per_card ON actions(card_id) WHERE status='pending';
CREATE INDEX actions_user_due_idx ON actions(user_id,due_on,id) WHERE status='pending';
CREATE INDEX actions_card_history_idx ON actions(user_id,card_id,created_at DESC,id DESC);
CREATE TABLE action_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  action_id uuid NOT NULL REFERENCES actions(id),
  event_type text NOT NULL CHECK (event_type IN ('created','rescheduled','completed','ended','replaced','cleared','card_terminal')),
  old_due_on date,
  new_due_on date,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX action_events_action_idx ON action_events(user_id,action_id,occurred_at,id);
