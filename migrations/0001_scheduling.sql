-- Send-later support and accurate daily email accounting.
-- Run once against existing databases (schema.sql includes these for fresh installs).
ALTER TABLE cards ADD COLUMN deliver_at TEXT;
ALTER TABLE cards ADD COLUMN sent_at TEXT;
UPDATE cards SET sent_at = created_at WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cards_deliver ON cards(email_status, deliver_at);
CREATE INDEX IF NOT EXISTS idx_cards_sent ON cards(sent_at);
