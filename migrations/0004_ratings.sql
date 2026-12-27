CREATE TABLE ratings (
  group_id TEXT NOT NULL REFERENCES groups (id),
  game TEXT NOT NULL, -- The game's name in lower case.
  player TEXT NOT NULL, -- Their name in lower case.
  stars INTEGER NOT NULL, -- 1 to 5.
  PRIMARY KEY (group_id, game, player)
);
