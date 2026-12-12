CREATE TABLE recovery_quarantines (
  user_id uuid NOT NULL REFERENCES users(id),
  card_id uuid NOT NULL,
  case_id uuid NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  PRIMARY KEY (user_id, card_id, case_id)
);
CREATE UNIQUE INDEX recovery_quarantines_active_card_idx ON recovery_quarantines(user_id,card_id) WHERE resolved_at IS NULL;

CREATE TABLE recovery_read_gate (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  state text NOT NULL CHECK (state IN ('closed','open')),
  verified_at timestamptz,
  CHECK (state='closed' OR verified_at IS NOT NULL)
);
INSERT INTO recovery_read_gate(singleton,state,verified_at) VALUES(true,'closed',NULL);
