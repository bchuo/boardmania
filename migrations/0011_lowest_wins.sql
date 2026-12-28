-- 1 for a game like golf, where the lowest score wins.
ALTER TABLE games ADD COLUMN lowest_wins INTEGER NOT NULL DEFAULT 0;
