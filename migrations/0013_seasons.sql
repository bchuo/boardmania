-- How many months each season of the race lasts: 3, 6 or 12. 0 while the group doesn't race in seasons.
-- Nothing else is saved about seasons, because the date of a game says which one it's in.
ALTER TABLE groups ADD COLUMN season_months INTEGER NOT NULL DEFAULT 0;
