-- Optional museum notes (date/medium, description, subject tags) shown
-- on the card when the sender opts in. JSON: {meta, desc, tags[]}.
ALTER TABLE cards ADD COLUMN artwork_about TEXT;
