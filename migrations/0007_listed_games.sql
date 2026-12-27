-- The game's name as someone added it to the list, so it shows up before it's played. NULL if nobody did.
ALTER TABLE games ADD COLUMN name TEXT;
