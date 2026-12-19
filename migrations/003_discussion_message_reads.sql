CREATE TABLE discussion_message_reads (
  message_id uuid NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX discussion_message_reads_user_idx
  ON discussion_message_reads (user_id, read_at DESC);
