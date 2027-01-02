-- Who a card is addressed to, printed on its front. Cards already emailed
-- take the name from the sender's recipients; link cards made before this
-- kept no name and go on saying "to you".
ALTER TABLE cards ADD COLUMN recipient_name TEXT;
UPDATE cards SET recipient_name =
  (SELECT r.name FROM recipients r WHERE r.user_id = cards.user_id AND r.email = cards.recipient_email);
