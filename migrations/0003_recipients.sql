-- Recipients a user has previously sent to, for one-click reuse in compose.
-- Upserted on every card send; name is kept fresh in case it changes.
CREATE TABLE IF NOT EXISTS recipients (
  user_id      TEXT NOT NULL REFERENCES users(id),
  email        TEXT NOT NULL,
  name         TEXT NOT NULL,
  last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, email)
);
CREATE INDEX IF NOT EXISTS idx_recipients_user ON recipients(user_id, last_used_at DESC);
