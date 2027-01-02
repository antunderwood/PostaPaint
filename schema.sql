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
  recipient_email TEXT NOT NULL,                 -- '' for a card shared by link
  recipient_name  TEXT,                          -- printed on the front; null if none was given
  resend_email_id TEXT,
  artwork_about   TEXT,                          -- optional museum notes, JSON {meta, desc, tags[]}
  message_font    TEXT NOT NULL DEFAULT 'serif', -- serif | garamond | script | sans
  message_color   TEXT NOT NULL DEFAULT 'ivory', -- ivory | gold | rose | blue
  email_status    TEXT NOT NULL DEFAULT 'sent',  -- scheduled | sent | delivered | bounced | complained | failed | link
  deliver_at      TEXT,                          -- UTC, only for scheduled cards
  reply_to_card_id TEXT,                         -- set when this card was sent back in reply to another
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

-- Written replies from recipients, shown on the card page. The card link
-- itself is the capability to reply, so there is no user_id here.
CREATE TABLE IF NOT EXISTS replies (
  id         TEXT PRIMARY KEY,
  card_id    TEXT NOT NULL REFERENCES cards(id),
  name       TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_replies_card ON replies(card_id, created_at);

-- Recipients a user has previously sent to, for one-click reuse in compose.
CREATE TABLE IF NOT EXISTS recipients (
  user_id      TEXT NOT NULL REFERENCES users(id),
  email        TEXT NOT NULL,
  name         TEXT NOT NULL,
  last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, email)
);
CREATE INDEX IF NOT EXISTS idx_recipients_user ON recipients(user_id, last_used_at DESC);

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
