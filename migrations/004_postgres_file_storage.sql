ALTER TABLE files
  ADD COLUMN content bytea;

ALTER TABLE files
  ADD COLUMN content_type text;

ALTER TABLE files
  ALTER COLUMN storage_key DROP NOT NULL;

ALTER TABLE users
  ADD COLUMN profile_picture_data bytea,
  ADD COLUMN profile_picture_content_type text;

CREATE TABLE chat_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename text NOT NULL,
  content_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 26214400),
  content bytea,
  message_id uuid UNIQUE REFERENCES chat_messages(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_attachments_unclaimed_idx
  ON chat_attachments (created_at)
  WHERE message_id IS NULL;
