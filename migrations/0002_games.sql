CREATE TABLE games (
  group_id TEXT NOT NULL REFERENCES groups (id),
  name_key TEXT NOT NULL, -- The game's name in lower case, so "azul" and "Azul" are one game.
  tags TEXT NOT NULL, -- JSON: what type of game it is.
  PRIMARY KEY (group_id, name_key)
);
