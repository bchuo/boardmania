-- Photos of a game that was played. The page makes them small first, so each one fits in a row.
CREATE TABLE photos (
  position INTEGER PRIMARY KEY AUTOINCREMENT, -- The order they were added in.
  group_id TEXT NOT NULL REFERENCES groups (id),
  play_id TEXT NOT NULL,
  id TEXT NOT NULL,
  jpeg BLOB NOT NULL,
  UNIQUE (group_id, id)
);
CREATE INDEX photos_by_play ON photos (group_id, play_id, id);
