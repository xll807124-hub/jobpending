CREATE TABLE progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  card_id uuid NOT NULL REFERENCES cards(id),
  occurred_on date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('applied','contact','interview','feedback','closed','other')),
  stage text NOT NULL CHECK (stage IN ('pending_application','applied','contacting','interviewing','offer','closed')),
  note varchar(5000) NOT NULL,
  contact varchar(2000),
  communication varchar(2000),
  interview_round integer CHECK (interview_round BETWEEN 1 AND 99),
  feedback varchar(2000),
  result varchar(2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX progress_card_timeline_idx ON progress(user_id, card_id, occurred_on DESC, created_at DESC, id DESC);
