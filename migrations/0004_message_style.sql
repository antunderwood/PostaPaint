-- Sender-chosen font and colour for the card message, from a fixed
-- curated set (validated server-side against an allow-list).
ALTER TABLE cards ADD COLUMN message_font TEXT NOT NULL DEFAULT 'serif';
ALTER TABLE cards ADD COLUMN message_color TEXT NOT NULL DEFAULT 'ivory';
