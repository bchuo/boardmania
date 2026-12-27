CREATE TABLE changes (
  position INTEGER PRIMARY KEY AUTOINCREMENT, -- The order things happened in.
  group_id TEXT NOT NULL REFERENCES groups (id),
  play_id TEXT NOT NULL,
  kind TEXT NOT NULL, -- 'logged' or 'changed'.
  player TEXT NOT NULL, -- Who did it, in lower case, or '' if they didn't say.
  name TEXT NOT NULL, -- The same name as they write it.
  at TEXT NOT NULL -- When, in UTC.
);
CREATE INDEX changes_by_play ON changes (group_id, play_id);
-- A game is logged once, even if the page sends it again after a lost reply.
CREATE UNIQUE INDEX logged_once ON changes (group_id, play_id) WHERE kind = 'logged';
