-- Named groups of recipients ("Family", "Book club") a user can send one
-- card to in a single go. Members carry their own name and email so a set
-- can hold people who have not been sent a card yet.
CREATE TABLE IF NOT EXISTS recipient_sets (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS recipient_set_members (
  set_id TEXT NOT NULL REFERENCES recipient_sets(id) ON DELETE CASCADE,
  email  TEXT NOT NULL,
  name   TEXT NOT NULL,
  PRIMARY KEY (set_id, email)
);
