-- People someone added before they've played. Everyone in a logged game is a player without being here.
CREATE TABLE players (
  position INTEGER PRIMARY KEY AUTOINCREMENT, -- The order they were added in.
  group_id TEXT NOT NULL REFERENCES groups (id),
  player TEXT NOT NULL, -- Their name in lower case.
  name TEXT NOT NULL, -- The same name as they write it.
  UNIQUE (group_id, player)
);
