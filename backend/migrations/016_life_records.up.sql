CREATE TABLE life_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  day date NOT NULL,
  title varchar(80) NOT NULL CHECK (length(btrim(title)) > 0),
  category text NOT NULL CHECK (category IN ('求职','学习','生活','运动')),
  done boolean NOT NULL DEFAULT false,
  interview_review_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX life_plans_user_created_idx ON life_plans(user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX life_plans_user_day_idx ON life_plans(user_id, day) WHERE deleted_at IS NULL;

CREATE TABLE habits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  title varchar(40) NOT NULL CHECK (length(btrim(title)) > 0),
  goal varchar(80),
  template_id text CHECK (template_id IS NULL OR template_id IN ('move','water','rest','outside')),
  last_checked_day date,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX habits_user_created_idx ON habits(user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;

CREATE TABLE moods (
  user_id uuid NOT NULL REFERENCES users(id),
  day date NOT NULL,
  value text CHECK (value IS NULL OR value IN ('happy','good','calm','low','tired')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);
CREATE INDEX moods_user_day_idx ON moods(user_id, day DESC);
