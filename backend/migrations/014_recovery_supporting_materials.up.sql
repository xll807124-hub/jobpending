CREATE TABLE recovery_supporting_materials (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL UNIQUE REFERENCES recovery_cases(id),
  user_id uuid NOT NULL REFERENCES users(id),
  operation_id uuid NOT NULL,
  content varchar(2000),
  body_recovered boolean NOT NULL DEFAULT true,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((body_recovered AND content IS NOT NULL AND length(btrim(content)) BETWEEN 1 AND 2000)
    OR (NOT body_recovered AND content IS NULL)),
  UNIQUE(user_id,operation_id)
);
CREATE INDEX recovery_supporting_materials_user_idx ON recovery_supporting_materials(user_id,submitted_at DESC);
