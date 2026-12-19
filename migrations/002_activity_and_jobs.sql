CREATE TABLE study_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES units(id) ON DELETE SET NULL,
  unit_key uuid GENERATED ALWAYS AS (COALESCE(unit_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED,
  activity_date date NOT NULL,
  seconds bigint NOT NULL DEFAULT 0 CHECK (seconds >= 0)
);
CREATE UNIQUE INDEX study_activity_user_unit_date_unique ON study_activity (user_id, unit_key, activity_date);
CREATE INDEX study_activity_user_date_idx ON study_activity (user_id, activity_date);

CREATE TABLE ingestion_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  attempts smallint NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id)
);
CREATE INDEX ingestion_jobs_queue_idx ON ingestion_jobs (status, created_at);

CREATE TABLE room_presence (
  room_id uuid NOT NULL REFERENCES discussion_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX room_presence_seen_idx ON room_presence (room_id, last_seen_at);
CREATE INDEX chunks_embedding_hnsw_idx ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX notifications_created_idx ON notifications (created_at DESC);

CREATE UNIQUE INDEX discussion_rooms_auto_cohort_unique
  ON discussion_rooms(year, lower(course)) WHERE type='auto';

CREATE TABLE oauth_states (
  state text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
ALTER TABLE users ADD COLUMN google_subject text UNIQUE;
CREATE TABLE oauth_codes (
  code_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
