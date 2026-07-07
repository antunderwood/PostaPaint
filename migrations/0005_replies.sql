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

-- A card sent as a reply to another card ("send a card back")
ALTER TABLE cards ADD COLUMN reply_to_card_id TEXT;
