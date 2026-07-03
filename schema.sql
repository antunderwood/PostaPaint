CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS login_tokens (
  token      TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cards (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id),
  artwork_source  TEXT NOT NULL,
  artwork_id      TEXT NOT NULL,
  artwork_title   TEXT NOT NULL,
  artwork_artist  TEXT NOT NULL,
  image_url       TEXT NOT NULL,
  sender_name     TEXT NOT NULL,
  message         TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  resend_email_id TEXT,
  artwork_about   TEXT,                          -- optional museum notes, JSON {meta, desc, tags[]}
  email_status    TEXT NOT NULL DEFAULT 'sent',  -- scheduled | sent | delivered | bounced | complained | failed
  deliver_at      TEXT,                          -- UTC, only for scheduled cards
  sent_at         TEXT,                          -- when the email actually went out
  opened_at       TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cards_created ON cards(created_at);
CREATE INDEX IF NOT EXISTS idx_cards_user ON cards(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cards_resend ON cards(resend_email_id);
CREATE INDEX IF NOT EXISTS idx_cards_deliver ON cards(email_status, deliver_at);
CREATE INDEX IF NOT EXISTS idx_cards_sent ON cards(sent_at);
CREATE INDEX IF NOT EXISTS idx_login_tokens_email ON login_tokens(email, created_at);
