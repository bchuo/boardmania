-- The vote on what to play tonight. A group has one at a time.
CREATE TABLE votes (
  group_id TEXT PRIMARY KEY REFERENCES groups (id),
  id TEXT NOT NULL,
  games TEXT NOT NULL, -- JSON: the names of the games to choose from.
  at TEXT NOT NULL, -- When it started, in UTC.
  ends TEXT NOT NULL, -- When it's gone, in UTC: the morning after.
  winner INTEGER, -- Which of the games won, counting from 0. NULL until the votes are counted.
  rolled INTEGER NOT NULL DEFAULT 0 -- 1 if the die had to choose between games that did equally well.
);
CREATE TABLE ballots (
  group_id TEXT NOT NULL REFERENCES groups (id),
  player TEXT NOT NULL, -- Who voted, in lower case. It can be someone who hasn't played yet.
  name TEXT NOT NULL, -- The same name as they write it.
  vote_id TEXT NOT NULL,
  phone TEXT NOT NULL, -- A secret of the phone they voted on, which can see how it's going.
  marks TEXT NOT NULL, -- JSON: 'want', 'ok' or 'pass' for each game, in the order of the vote.
  PRIMARY KEY (group_id, player)
);
