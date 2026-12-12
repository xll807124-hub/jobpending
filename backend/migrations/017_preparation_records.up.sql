CREATE TABLE weekly_learning (
  user_id uuid NOT NULL REFERENCES users(id),
  week_start date NOT NULL,
  title varchar(100) NOT NULL CHECK (length(btrim(title)) > 0),
  detail varchar(200),
  target integer NOT NULL CHECK (target BETWEEN 1 AND 30),
  completed integer NOT NULL DEFAULT 0 CHECK (completed >= 0 AND completed <= 30),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, week_start),
  CONSTRAINT weekly_learning_progress_check CHECK (completed <= target)
);

CREATE TABLE interview_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  day date NOT NULL,
  company varchar(80) NOT NULL CHECK (length(btrim(company)) > 0),
  role varchar(80) NOT NULL CHECK (length(btrim(role)) > 0),
  questions varchar(1000) NOT NULL CHECK (length(btrim(questions)) > 0),
  answer varchar(1000),
  improve varchar(1000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX interview_reviews_user_created_idx ON interview_reviews(user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;

CREATE TABLE career_stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  title varchar(150) NOT NULL CHECK (length(btrim(title)) > 0),
  category text NOT NULL CHECK (category IN ('项目经历','岗位经历','专业技能')),
  situation varchar(5000),
  task varchar(5000),
  action varchar(5000) NOT NULL CHECK (length(btrim(action)) > 0),
  result varchar(5000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX career_stories_user_created_idx ON career_stories(user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;

CREATE TABLE skill_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  title varchar(150) NOT NULL CHECK (length(btrim(title)) > 0),
  weekly varchar(5000) NOT NULL CHECK (length(btrim(weekly)) > 0),
  target integer NOT NULL CHECK (target BETWEEN 1 AND 100),
  progress integer NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  outcome varchar(5000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT skill_goals_progress_lte_target CHECK (progress <= target)
);
CREATE INDEX skill_goals_user_created_idx ON skill_goals(user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;

ALTER TABLE life_plans
  ADD CONSTRAINT life_plans_interview_review_fk
  FOREIGN KEY (interview_review_id) REFERENCES interview_reviews(id);
CREATE UNIQUE INDEX life_plans_interview_review_uidx
  ON life_plans(interview_review_id)
  WHERE interview_review_id IS NOT NULL AND deleted_at IS NULL;
