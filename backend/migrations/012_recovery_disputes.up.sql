ALTER TABLE recovery_cases DROP CONSTRAINT recovery_cases_status_check;
ALTER TABLE recovery_cases ADD CONSTRAINT recovery_cases_status_check CHECK (status IN ('investigating','recovered','unrecoverable','disputed','escalated','closed'));
ALTER TABLE recovery_cases ADD COLUMN decision_at timestamptz;
ALTER TABLE recovery_cases ADD COLUMN next_deadline_at timestamptz;
ALTER TABLE recovery_cases ADD COLUMN evidence_extension_used boolean NOT NULL DEFAULT false;
ALTER TABLE recovery_cases ADD COLUMN final_notice_at timestamptz;
ALTER TABLE recovery_cases ADD COLUMN original_expires_at timestamptz;
ALTER TABLE recovery_cases ADD COLUMN cleanup_after timestamptz;
ALTER TABLE recovery_holds ADD COLUMN cleanup_after timestamptz;
CREATE TABLE recovery_disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL UNIQUE REFERENCES recovery_cases(id),
  user_id uuid NOT NULL REFERENCES users(id),
  operation_id uuid NOT NULL,
  reason varchar(2000) NOT NULL CHECK (length(btrim(reason)) > 0),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,operation_id)
);
CREATE INDEX recovery_disputes_user_idx ON recovery_disputes(user_id,submitted_at DESC);
CREATE TABLE recovery_decision_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES recovery_cases(id),
  decision text NOT NULL,
  actor text NOT NULL,
  reason text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_decision_audit_case_idx ON recovery_decision_audit(case_id,decided_at,id);
