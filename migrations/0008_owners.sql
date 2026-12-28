CREATE TABLE owners (
  group_id TEXT NOT NULL REFERENCES groups (id),
  game TEXT NOT NULL, -- The game's name in lower case.
  player TEXT NOT NULL, -- Who owns it, in lower case. It can be someone who hasn't played yet.
  name TEXT NOT NULL, -- The same name as they write it.
  PRIMARY KEY (group_id, game, player)
);
