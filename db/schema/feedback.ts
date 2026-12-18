// Visitor feedback (suggestions, bugs, questions). No IP addresses are stored.
export const feedbackSchema = `
CREATE TABLE IF NOT EXISTS feedback (
  id         TEXT   PRIMARY KEY,
  kind       TEXT   NOT NULL CHECK (kind IN ('suggestion', 'bug', 'question', 'other')),
  message    TEXT   NOT NULL,
  email      TEXT,
  page_path  TEXT,
  user_id    TEXT   REFERENCES users(id) ON DELETE SET NULL,
  status     TEXT   NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'archived')),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS feedback_status_created_idx ON feedback(status, created_at DESC);
`;
