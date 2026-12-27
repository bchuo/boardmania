CREATE TABLE pieces (
  group_id TEXT NOT NULL REFERENCES groups (id),
  player TEXT NOT NULL, -- Their name in lower case.
  color INTEGER NOT NULL, -- Which of the .c0 to .c7 classes.
  shape INTEGER NOT NULL, -- Which of the #shape-0 to #shape-5 drawings.
  PRIMARY KEY (group_id, player),
  UNIQUE (group_id, color, shape) -- Two people can't choose the same piece.
);
