CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text NOT NULL,
  student_email text,
  password_hash text NOT NULL,
  profile_picture_url text,
  role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'moderator', 'admin')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'banned')),
  moderator_scope jsonb,
  campus text,
  admission_number text,
  year_of_study smallint CHECK (year_of_study BETWEEN 1 AND 8),
  course text,
  phone_number text,
  id_number text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_unique ON users (lower(email));
CREATE UNIQUE INDEX users_student_email_lower_unique ON users (lower(student_email)) WHERE student_email IS NOT NULL;

CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);

CREATE TABLE units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  course text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX units_owner_created_idx ON units (owner_id, created_at DESC);

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  uploader_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_type text NOT NULL CHECK (file_type IN ('pdf', 'docx', 'pptx', 'image')),
  storage_key text NOT NULL UNIQUE,
  original_filename text NOT NULL,
  ingestion_status text NOT NULL DEFAULT 'pending' CHECK (ingestion_status IN ('pending', 'processing', 'ready', 'failed')),
  failure_reason text,
  byte_size bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_unit_created_idx ON files (unit_id, created_at DESC);

CREATE TABLE chat_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES units(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT 'New chat',
  model text NOT NULL DEFAULT 'openrouter/free',
  pinned boolean NOT NULL DEFAULT false,
  study_seconds bigint NOT NULL DEFAULT 0 CHECK (study_seconds >= 0),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_sessions_user_active_idx ON chat_sessions (user_id, pinned DESC, last_active_at DESC);

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL,
  attachment_storage_key text,
  attachment_name text,
  attachment_type text,
  retrieved_chunk_ids uuid[] NOT NULL DEFAULT '{}',
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_session_created_idx ON chat_messages (session_id, created_at);

CREATE TABLE chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  unit_id uuid NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content text NOT NULL,
  embedding vector(768) NOT NULL,
  source_location text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chunks_owner_unit_idx ON chunks (owner_id, unit_id);

CREATE TABLE discussion_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  type text NOT NULL DEFAULT 'custom' CHECK (type IN ('auto', 'custom')),
  year smallint NOT NULL CHECK (year BETWEEN 1 AND 8),
  course text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  closed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX discussion_rooms_cohort_idx ON discussion_rooms (year, course, created_at);

CREATE TABLE room_members (
  room_id uuid NOT NULL REFERENCES discussion_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);
CREATE TABLE room_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES discussion_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX room_messages_room_created_idx ON room_messages (room_id, created_at);
CREATE TABLE room_mutes (
  room_id uuid NOT NULL REFERENCES discussion_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);
CREATE TABLE room_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES discussion_rooms(id) ON DELETE CASCADE,
  invited_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, invited_user_id)
);
CREATE TABLE room_calls (
  room_id uuid PRIMARY KEY REFERENCES discussion_rooms(id) ON DELETE CASCADE,
  started_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meet_url text,
  started_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  body text NOT NULL,
  audience jsonb NOT NULL DEFAULT '{"type":"all"}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE notification_reads (
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);
CREATE TABLE moderation_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  reason text,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

