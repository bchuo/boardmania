const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// stats.js is a plain browser script, so its functions are collected here by name.
const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'stats.js'), 'utf8');
const names = [...code.matchAll(/^function (\w+)/gm)].map(match => match[1]);
const stats = new Function(`${code}\nreturn { ${names.join(', ')} };`)();

// A game with the first `winners` players winning.
const play = (game, players, winners = 1, more = {}) => (
  { id: game, game, date: '2026-02-28', players, winners: players.slice(0, winners), team: '', scores: [], places: [], ...more }
);

test('inventory only shows owned games and keeps their play counts', () => {
  const group = {
    plays: [play('Azul', ['Sam']), play('Catan', ['Lee'])],
    games: [{ name: 'root', listed: 'Root' }, { name: 'chess', listed: 'Chess' }],
    owners: [{ game: 'catan', name: 'Lee' }, { game: 'root', name: 'Sam' }],
  };
  const inventory = () => stats.inventoryGames(group).map(({ name, plays }) => [name, plays]);
  assert.deepEqual(inventory(), [['Catan', 1], ['Root', 0]]);
  assert.deepEqual(stats.gamesOf(group).map(({ name }) => name), ['Azul', 'Catan', 'Chess', 'Root']);

  group.owners.push({ game: 'azul', name: 'Sam' }, { game: 'azul', name: 'Lee' }, { game: 'chess', name: 'Lee' });
  assert.deepEqual(inventory(), [['Azul', 1], ['Catan', 1], ['Chess', 0], ['Root', 0]]);
});

test('a day falls in one season, whatever its length', () => {
  assert.deepEqual(stats.seasonOf('2026-12-31', 3), { start: '2026-10-01', end: '2026-12-31', name: 'Oct–Dec 2026' });
  assert.deepEqual(stats.seasonOf('2027-01-01', 3), { start: '2027-01-01', end: '2027-03-31', name: 'Jan–Mar 2027' });
  assert.deepEqual(stats.seasonOf('2026-06-30', 6), { start: '2026-01-01', end: '2026-06-30', name: 'Jan–Jun 2026' });
  assert.deepEqual(stats.seasonOf('2026-07-01', 6), { start: '2026-07-01', end: '2026-12-31', name: 'Jul–Dec 2026' });
  assert.deepEqual(stats.seasonOf('2028-02-29', 12), { start: '2028-01-01', end: '2028-12-31', name: '2028' });
});

test('earlier seasons are the ones with games, latest first, without this one or later ones', () => {
  const plays = ['2026-02-01', '2026-12-28', '2026-08-01', '2025-03-31', '2026-09-30', '2027-05-01'].map(date => play('Azul', ['Sam', 'Kim'], 1, { date }));
  assert.deepEqual(stats.pastSeasons(plays, 3, '2026-12-28').map(({ name }) => name), ['Jul–Sep 2026', 'Jan–Mar 2026', 'Jan–Mar 2025']);
  assert.deepEqual(stats.pastSeasons(plays, 12, '2026-12-31').map(({ name }) => name), ['2025']);
  assert.deepEqual(stats.pastSeasons(plays, 12, '2027-01-01').map(({ name }) => name), ['2026', '2025']);
  assert.deepEqual(stats.pastSeasons([], 3, '2026-12-28'), []);
});

test('the most wins in a finished season takes its trophy, and it follows the games', () => {
  const on = (date, winner, more) => play('Azul', [winner, ...['Sam', 'Kim', 'Lee'].filter(name => name !== winner)], 1, { date, ...more });
  const spring = [on('2026-04-01', 'Sam'), on('2026-05-01', 'Sam'), on('2026-05-02', 'Kim'), on('2026-06-01', 'Lee'), on('2026-06-30', 'Kim')];
  const won = (plays, today = '2026-07-01', months = 3) => stats.seasonChampions(plays, months, today).map(({ name, champions, wins }) => [name, champions.sort(), wins]);
  assert.deepEqual(won(spring), [['Apr–Jun 2026', ['Kim', 'Sam'], 2]]); // A tie shares it.
  assert.deepEqual(won(spring, '2026-06-30'), []); // It isn't over yet.
  assert.deepEqual(won([...spring, on('2026-05-05', 'Sam')]), [['Apr–Jun 2026', ['Sam'], 3]]); // Added later.
  assert.deepEqual(won([...spring.slice(1), on('2026-04-01', 'Kim')]), [['Apr–Jun 2026', ['Kim'], 3]]); // Changed later.
  assert.deepEqual(won(spring.slice(1)), []); // Too few games.
  assert.deepEqual(won(spring.map(entry => ({ ...entry, winners: [] }))), []); // Nobody won anything.
  const summer = ['07', '08', '08', '09', '09'].map(month => on(`2026-${month}-10`, 'Lee'));
  assert.deepEqual(won([...spring, ...summer], '2026-10-01').map(([name]) => name), ['Jul–Sep 2026', 'Apr–Jun 2026']);
  assert.deepEqual(won([...spring, ...summer], '2027-01-01', 12), [['2026', ['Lee'], 6]]);
});

test('games are counted once whatever their capitals, and tags belong to the game', () => {
  const group = {
    plays: [play('Azul', ['Sam', 'Kim']), play('Wingspan', ['Kim', 'Sam']), play('azul', ['Kim', 'Sam'], 1, { date: '2026-03-01' })],
    games: [{ name: 'azul', tags: ['Tiles', 'Strategy'] }, { name: 'wingspan', tags: ['strategy'] }, { name: 'chess', tags: ['Duel'] }],
  };
  assert.deepEqual(stats.gamesPlayed(group.plays), [{ name: 'Azul', plays: 2, last: '2026-03-01' }, { name: 'Wingspan', plays: 1, last: '2026-02-28' }]);
  assert.deepEqual(stats.tagsOf(group, 'AZUL'), ['Tiles', 'Strategy']);
  assert.deepEqual(stats.tagsOf(group, 'Catan'), []);
  assert.deepEqual(stats.tagsInUse(group), ['Strategy', 'Tiles']); // Nobody has played chess.
  assert.ok(stats.isTagged(group, 'Wingspan', 'Strategy'));
});

test('a picked game keeps its place when a friend renames it', () => {
  const before = { plays: [play('Azul', ['Sam', 'Kim'], 1, { id: 'one' })], games: [{ name: 'root', tags: [], listed: 'Root' }] };
  const known = stats.gamesOnList(before);
  assert.deepEqual(known, [['Azul', 'one'], ['Root', '']]);
  const after = { plays: [play('Azul Duel', ['Sam', 'Kim'], 1, { id: 'one' })], games: [{ name: 'root', tags: [], listed: 'Root' }] };
  assert.deepEqual(stats.currentNames(after, ['azul', 'Root', 'Chess'], known), ['Azul Duel', 'Root', 'Chess']); // Chess was typed.
  assert.deepEqual(stats.currentNames(after, ['Azul', 'Azul Duel'], known), ['Azul Duel']);
  assert.deepEqual(stats.currentNames({ plays: [], games: [] }, ['Azul', 'Root', 'Chess'], known), ['Chess']); // Taken off the list.
  assert.deepEqual(stats.currentNames(after, ['Azul'], null), ['Azul']); // Saved before this was kept.
});

test('games nobody has played yet come last, and count once they are', () => {
  const group = {
    plays: [play('Azul', ['Sam', 'Kim'])],
    games: [{ name: 'azul', tags: [], listed: 'AZUL' }, { name: 'root', tags: ['War'], listed: 'Root' }, { name: 'chess', tags: ['Duel'] }, { name: 'ark nova', tags: [], listed: 'Ark Nova' }],
  };
  assert.deepEqual(stats.gamesOf(group).map(({ name, plays }) => [name, plays]), [['Azul', 1], ['Ark Nova', 0], ['Root', 0]]); // Chess only has a tag.
  group.owners = [{ game: 'root', name: 'Sam' }];
  assert.deepEqual(stats.matchingGames(group, 'roto'), ['Root']);
  assert.deepEqual(stats.tagsInUse(group), []); // There's nothing to see for that type yet.
  assert.deepEqual(stats.tagsInUse(group, stats.gamesOf(group)), ['War']);
});

test('owners are shown under the names people use now, players or not', () => {
  const group = {
    plays: [play('Azul', ['Sam', 'Kim'])], games: [],
    owners: [{ game: 'azul', name: 'SAM' }, { game: 'azul', name: 'Lee' }, { game: 'root', name: 'Kim' }],
  };
  assert.deepEqual(stats.ownersOf(group, 'Azul'), ['Lee', 'Sam']);
  assert.deepEqual(stats.ownersOf(group, 'Catan'), []);
  assert.deepEqual(stats.ownersOf({ ...group, owners: undefined }, 'Azul'), []);
});

test('a misspelled name is told apart from another game', () => {
  for (const [a, b] of [['Wingspam', 'Wingspan'], ['Azull', 'Azul'], ['ticket-to-ride', 'Ticket to Ride']]) assert.ok(stats.alike(a, b), a);
  for (const [a, b] of [['Azul', 'Catan'], ['Go', 'Uno'], ['Catan', 'Catan Junior']]) assert.ok(!stats.alike(a, b), a);
});

test('match suggestions use inventory before limiting results and follow owner changes', () => {
  const group = {
    plays: ['Root', ...Array.from({ length: 7 }, (_, i) => 'Root ' + i)].map(game => play(game, ['Sam'])),
    games: [{ name: 'root riverfolk', listed: 'Root Riverfolk' }],
    owners: [{ game: 'root riverfolk', name: 'Lee' }, { game: 'root', name: 'Sam' }],
  };
  assert.deepEqual(stats.recentGames(group), ['Root', 'Root Riverfolk']);
  assert.deepEqual(stats.matchingGames(group, 'roo'), ['Root', 'Root Riverfolk']);
  group.owners.pop();
  assert.deepEqual(stats.recentGames(group), ['Root Riverfolk']);
  assert.deepEqual(stats.matchingGames(group, 'roo'), ['Root Riverfolk']);
  assert.equal(stats.gamesOf(group).length, 9);
});

test('past games are suggested from part of a name, and through typos', () => {
  const plays = ['Ticket to Ride', 'Wingspan', 'The Crew', 'Orléans', 'Go', 'Azul', 'Catan', '7 Wonders'].map(game => play(game, ['Sam']));
  const owners = [...plays.map(({ game }) => game), 'Go Fish', 'Argo'].map(game => ({ game: game.toLowerCase(), name: 'Sam' }));
  const suggest = typed => stats.matchingGames({ plays, games: [], owners }, typed);
  assert.deepEqual(suggest('tick'), ['Ticket to Ride']);
  assert.deepEqual(suggest('ticket-to-ride'), ['Ticket to Ride']);
  assert.deepEqual(suggest('crew'), ['The Crew']);
  assert.deepEqual(suggest('orleans'), ['Orléans']);
  assert.deepEqual(suggest('Wignspan'), ['Wingspan']);
  assert.deepEqual(suggest('Wingspn'), ['Wingspan']);
  assert.deepEqual(suggest('wongs'), ['Wingspan']); // Still typing.
  assert.deepEqual(suggest('Root'), []);
  assert.deepEqual(suggest('G'), ['Go']);
  assert.deepEqual(suggest('  !'), []);
  assert.notEqual(stats.plain('ガス'), stats.plain('カス')); // Two different words.
  assert.notEqual(stats.plain('Uno+'), stats.plain('Uno'));
  assert.notEqual(stats.plain('♟️'), stats.plain('♠️'));
  assert.deepEqual(stats.matchingGames({ plays: [...plays, play('Go Fish', ['Sam']), play('Go Fish', ['Sam']), play('Argo', ['Sam'])], games: [], owners }, 'go'), ['Go Fish', 'Go', 'Argo']);
});

test('streaks follow the order games were played, and same-day games the order they were logged', () => {
  const plays = [
    play('Azul', ['Sam', 'Kim'], 1, { date: '2026-03-02' }),
    play('Azul', ['Kim', 'Sam'], 1, { date: '2026-03-02' }),
    play('Azul', ['Sam', 'Kim'], 2, { date: '2026-03-02' }),
    play('Azul', ['Sam', 'Kim'], 1, { date: '2026-03-01' }), // Logged late.
    play('Azul', ['Kim', 'Lee'], 1, { date: '2026-03-03' }), // Sam sat this one out.
  ];
  assert.deepEqual(stats.streaksOf(plays, 'sam'), { current: 1, best: 2 });
  assert.deepEqual(stats.streaksOf(plays, 'Kim'), { current: 3, best: 3 });
  assert.deepEqual(stats.streaksOf(plays, 'Lee'), { current: 0, best: 0 });
});

test('wins are counted for every type a game has', () => {
  const group = {
    plays: [play('Azul', ['Sam', 'Kim']), play('Azul', ['Kim', 'Sam']), play('Codenames', ['Sam', 'Kim'], 2), play('Chess', ['Sam', 'Kim']), play('Codenames', ['Kim', 'Lee'])],
    games: [{ name: 'azul', tags: ['Tiles', 'Strategy'] }, { name: 'codenames', tags: ['Party'] }],
  };
  assert.deepEqual(stats.winsByTag(group, 'sam'), [{ tag: 'Strategy', plays: 2, wins: 1 }, { tag: 'Tiles', plays: 2, wins: 1 }, { tag: 'Party', plays: 1, wins: 1 }]);
  assert.deepEqual(stats.winsByTag(group, 'Alexandria'), []);
});

test('someone with more points than a winner is noticed', () => {
  const players = ['Sam', 'Kim', 'Lee'];
  assert.deepEqual(stats.outscored(players, ['kim'], [10, 30, 20]), []);
  assert.deepEqual(stats.outscored(players, ['Sam'], [10, 30, 20]), ['Kim']);
  assert.deepEqual(stats.outscored(players, ['Sam'], [10, 30, 30]), ['Kim', 'Lee']);
  assert.deepEqual(stats.outscored(players, ['Kim', 'Lee'], [10, 30, 20]), ['Kim']); // A tie needs equal scores.
  assert.deepEqual(stats.outscored(players, ['Kim'], [30, 30, 20]), []); // Kim won the tiebreaker.
  assert.deepEqual(stats.outscored(players, ['Sam'], [-5, 0, null]), ['Kim']);
  assert.deepEqual(stats.outscored(players, ['Sam'], [null, 30, 20]), []);
  assert.deepEqual(stats.outscored(players, ['Sam'], [null, null, null]), []);
  assert.deepEqual(stats.outscored(players, [], [10, 30, 20]), []);
});

test('in a game like golf, fewer points beat a winner', () => {
  const players = ['Sam', 'Kim', 'Lee'];
  assert.deepEqual(stats.outscored(players, ['Sam'], [10, 30, 20], true), []);
  assert.deepEqual(stats.outscored(players, ['Kim'], [10, 30, 20], true), ['Sam']);
  assert.deepEqual(stats.outscored(players, ['Sam'], [10, 10, 20], true), []); // Sam won the tiebreaker.
  assert.deepEqual(stats.outscored(players, ['Sam'], [-5, 0, null], true), []);
  const group = { games: [{ name: 'golf', tags: [], lowestWins: true }, { name: 'azul', tags: [] }] };
  assert.deepEqual(['Golf', 'Azul', 'Chess'].map(game => stats.lowestWins(group, game)), [true, false, false]);
});

test('places are told as 1st, 2nd, 3rd', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 20].map(stats.ordinal), ['1st', '2nd', '3rd', '4th', '11th', '20th']);
});

test('the average place leaves out games without an order', () => {
  const plays = [play('Azul', ['Sam', 'Kim', 'Lee'], 1, { places: [1, 2, 3] }), play('Azul', ['Kim', 'Sam', 'Lee'], 1, { places: [1, 2, 3] }), play('Azul', ['Sam', 'Kim'])];
  assert.deepEqual(stats.averagePlace(plays, 'kim'), { plays: 2, average: 1.5 });
  assert.equal(stats.averagePlace(plays, 'Alexandria').plays, 0);
});

test('results in a game run from oldest to newest', () => {
  const plays = [
    play('Azul', ['Sam', 'Kim'], 1, { date: '2026-03-02', places: [1, 2] }),
    play('azul', ['Kim', 'Sam', 'Lee'], 1, { date: '2026-03-01', scores: [9, 0, null] }),
    play('Azul', ['Sam', 'Kim'], 1, { date: '2026-03-02', places: [1, 2], scores: [4, 7] }),
    play('Azul', ['Sam', 'Kim']), // Nothing to draw.
    play('Chess', ['Sam', 'Kim'], 1, { places: [1, 2] }),
    play('Azul', ['Kim', 'Lee'], 1, { places: [1, 2] }),
  ];
  assert.deepEqual(stats.resultsIn(plays, 'Sam', 'Azul'), [
    { date: '2026-03-01', place: null, score: 0, players: 3 },
    { date: '2026-03-02', place: 1, score: null, players: 2 },
    { date: '2026-03-02', place: 1, score: 4, players: 2 },
  ]);
});

test('head-to-head counts games one of them won, or who finished higher', () => {
  const plays = [
    play('Azul', ['Sam', 'Kim', 'Lee'], 1, { places: [1, 2, 3] }),
    play('Azul', ['Sam', 'Kim', 'Lee'], 1, { places: [1, 3, 2], date: '2026-03-05' }),
    play('Codenames', ['Sam', 'Kim', 'Lee'], 2),
    play('Pandemic', ['Sam', 'Kim'], 2, { team: 'won' }),
    play('Chess', ['Kim', 'Sam'], 1),
  ];
  const { together, wins, last } = stats.headToHead(plays, 'sam', 'Kim');
  assert.deepEqual([together, wins, last.date], [5, [2, 1], '2026-03-05']);
  assert.deepEqual(stats.headToHead(plays, 'Kim', 'Lee').wins, [1, 0]); // Only Codenames.
  assert.deepEqual(stats.headToHead(plays, 'Kim', 'Lee', 'place').wins, [2, 1]);
  assert.deepEqual(stats.headToHead(plays, 'Kim', 'Alexandria'), { together: 0, wins: [0, 0], last: null });
  assert.deepEqual(stats.biggestRivalry(plays).names, ['Sam', 'Kim']);
  assert.equal(stats.biggestRivalry([play('Solo', ['Sam'])]), null);
});

test('everyone gets a different piece, and choosing one moves as few others as possible', () => {
  const names = ['sam', 'kim', 'lee', 'alexandria', 'jo'];
  const automatic = stats.dealPieces(names, []);
  assert.deepEqual(automatic.get('sam'), { color: 0, shape: 0 });
  assert.deepEqual(automatic.get('lee'), { color: 2, shape: 2 });
  const chosen = stats.dealPieces(names, [{ name: 'jo', color: 2, shape: 2 }, { name: 'gone', color: 1, shape: 1 }]);
  assert.deepEqual(chosen.get('jo'), { color: 2, shape: 2 });
  assert.deepEqual([chosen.get('sam'), chosen.get('alexandria')], [automatic.get('sam'), automatic.get('alexandria')]);
  assert.equal(new Set([...chosen.values()].map(piece => JSON.stringify(piece))).size, names.length);
  const many = Array.from({ length: 31 }, (_, index) => `player ${index}`);
  const busy = stats.dealPieces(many, [{ name: 'player 0', color: 4, shape: 0 }, { name: 'player 1', color: 5, shape: 1 }]);
  assert.equal(new Set([...busy.values()].map(piece => JSON.stringify(piece))).size, 31);
  const crowd = stats.dealPieces(Array.from({ length: 40 }, (_, index) => `player ${index}`), [{ name: 'player 0', color: 3, shape: 3 }]);
  assert.equal(crowd.size, 40);
  assert.ok([...crowd.values()].every(piece => piece.color < 8 && piece.shape < 6));
});

test('ratings show the best first, under the names people use now', () => {
  const group = {
    plays: [play('Azul', ['Sam', 'Kim', 'Lee'])],
    ratings: [{ game: 'azul', player: 'kim', stars: 5 }, { game: 'azul', player: 'gone', stars: 1 }, { game: 'azul', player: 'lee', stars: 2 }, { game: 'chess', player: 'sam', stars: 1 }],
  };
  assert.deepEqual(stats.ratingsOf(group, 'Azul'), [{ name: 'Kim', stars: 5 }, { name: 'Lee', stars: 2 }]);
  assert.equal(stats.averageStars(stats.ratingsOf(group, 'Azul')), 3.5);
  assert.equal(stats.averageStars([]), null);
});

test('the last to win a game holds its title, and a tie shares it', () => {
  const on = (date, players, winners, more) => play('Azul', players, winners, { date, ...more });
  const plays = [
    on('2026-01-01', ['Sam', 'Kim'], 1),
    on('2026-01-03', ['Kim', 'Sam'], 1),
    on('2026-01-02', ['Sam', 'Kim'], 1), // Logged late.
    on('2026-01-04', ['Kim', 'Lee'], 1),
    on('2026-01-05', ['Lee', 'Sam'], 2, { team: 'won' }),
    on('2026-01-06', ['Lee'], 1),
    on('2026-01-07', ['Lee', 'Sam'], 0),
  ];
  assert.deepEqual(stats.championsOf(plays, 'azul'), [{ name: 'Kim', since: '2026-01-03', defended: 1 }]);
  const tied = [...plays, on('2026-01-08', ['Lee', 'Kim', 'Sam'], 2)];
  assert.deepEqual(stats.championsOf(tied, 'Azul'), [{ name: 'Lee', since: '2026-01-08', defended: 0 }, { name: 'Kim', since: '2026-01-03', defended: 2 }]);
  assert.deepEqual(stats.titlesOf(tied, 'kim'), ['Azul']);
  assert.deepEqual(stats.titlesOf(tied, 'Sam'), []);
  assert.deepEqual(stats.championsOf([on('2026-01-01', ['Sam'], 1)], 'Azul'), []);
});

test('a winning team gets its wins, and leaves the title alone', () => {
  const plays = [
    play('Codenames', ['Alex', 'Sam'], 1, { date: '2026-01-01' }),
    play('Codenames', ['Sam', 'Priya', 'Alex', 'Jo'], 2, { date: '2026-01-02', team: 'side' }),
  ];
  assert.deepEqual(stats.championsOf(plays, 'Codenames').map(({ name }) => name), ['Alex']);
  assert.deepEqual(stats.standings(plays).map(({ name, wins }) => [name, wins]), [['Alex', 1], ['Sam', 1], ['Priya', 1], ['Jo', 0]]);
  assert.deepEqual(stats.streaksOf(plays, 'Priya'), { current: 1, best: 1 });
  assert.deepEqual(stats.headToHead(plays, 'Sam', 'Alex').wins, [1, 1]);
  assert.deepEqual(stats.headToHead(plays, 'Sam', 'Priya').wins, [0, 0]);
});

test('a win says the one biggest thing it changed, and only what’s still true', () => {
  let made = 0;
  const on = (day, players, winners = 1, more = {}) => play('Azul', players, winners, { id: String(made++), date: `2026-01-${String(day).padStart(2, '0')}`, ...more });
  const said = (earlier, latest) => stats.whatChanged([...earlier, latest], latest);

  // Titles
  const sams = [on(1, ['Sam', 'Alex'])];
  assert.equal(said([], on(1, ['Sam', 'Alex'])), ''); // Nobody had it before.
  assert.equal(said(sams, on(2, ['sam', 'Alex'])), '');
  assert.equal(said(sams, on(2, ['Alex', 'Kim'])), 'and takes the title from Sam');
  assert.equal(said(sams, on(2, ['Alex', 'Kim'], 1, { game: 'Root' })), '');
  assert.equal(said(sams, on(2, ['Alex', 'Kim', 'Lee'], 2)), 'and take the title from Sam');
  assert.equal(said(sams, on(2, ['Alex', 'Sam'], 2)), 'and now share the title');
  assert.equal(said([on(1, ['Sam', 'Alex'], 2)], on(2, ['Sam', 'Alex'])), 'and has the title alone now');
  assert.equal(said([on(3, ['Sam', 'Alex'])], on(2, ['Alex', 'Sam'])), ''); // Sam won it back since.
  assert.equal(said(sams, on(1, ['Alex', 'Sam'])), 'and takes the title from Sam'); // Later that day.
  assert.equal(said(sams, on(2, ['Alex'])), '');
  assert.equal(said(sams, on(2, ['Alex', 'Kim', 'Sam'], 2, { team: 'side' })), '');
  assert.equal(said(sams, on(2, ['Alex', 'Sam'], 2, { team: 'won' })), '');
  assert.equal(said(sams, on(2, ['Alex', 'Sam'], 0)), '');

  // Leads, once both have won a few
  const level = [on(1, ['Sam', 'Alex']), on(2, ['Alex', 'Sam']), on(3, ['Sam', 'Alex']), on(4, ['Alex', 'Sam'])];
  assert.equal(said(level, on(5, ['Sam', 'Alex'])), 'and now leads Alex 3–2');
  assert.equal(said(level, on(1, ['Sam', 'Alex'])), 'and now leads Alex 3–2'); // True whenever it was.
  assert.equal(said(level.slice(0, 2), on(5, ['Alex', 'Sam'])), ''); // 2–1 is too early.
  assert.equal(said([...level, on(5, ['Sam', 'Alex'])], on(6, ['Sam', 'Alex'])), ''); // Already ahead.

  // Streaks, which come before the rest
  const streak = [1, 2, 3, 4].map(day => on(day, ['Priya', 'Sam', 'Alex']));
  assert.equal(said(streak, on(5, ['Sam', 'Priya'])), 'and ends Priya’s streak of 4');
  assert.equal(said(streak, on(5, ['Sam', 'Alex', 'Priya'], 2, { team: 'side' })), 'and end Priya’s streak of 4');
  assert.equal(said(streak, on(5, ['Sam', 'Priya'], 2)), 'and now share the title'); // Priya won too.
  assert.equal(said(streak, on(2, ['Sam', 'Priya'])), ''); // Priya has won since.
  assert.equal(said(streak.slice(0, 2), on(5, ['Sam', 'Priya'])), 'and takes the title from Priya'); // Two isn't a streak yet.
});

test('a recap only gives awards somebody earned', () => {
  const group = { ratings: [{ game: 'azul', player: 'sam', stars: 5 }, { game: 'azul', player: 'kim', stars: 4 }] };
  const on = (day, players, more = {}) => play('Azul', players, 1, { date: `2026-01-0${day}`, places: [1, 2, 3], note: '', ...more });
  group.plays = [
    on(1, ['Sam', 'Lee', 'Kim']), on(2, ['Sam', 'Lee', 'Kim'], { note: 'Lee spilled the tea.' }), on(3, ['Sam', 'Lee', 'Kim']),
    on(4, ['Kim', 'Lee', 'Sam']), on(5, ['Kim', 'Sam', 'Lee']), on(6, ['Sam', 'Kim']  , { places: [1, 2] }),
  ];
  const awards = Object.fromEntries(stats.recapAwards(group, group.plays).map(({ title, headline, words }) => [title, `${headline}: ${words}`]));
  assert.deepEqual(awards, {
    'Top of the table': 'Sam: 4 wins',
    'Most improved': 'Kim: Won 0 of the first 3, then 2 of the last 3',
    'Biggest rivalry': 'Sam vs. Kim: 4 – 2 in 6 games together',
    'So close': 'Lee: Came 2nd 4 times',
    'Most played': 'Azul: 6 times',
    'Best loved': 'Azul: 4.5 stars from 2 players',
    'One for the books': 'Azul: “Lee spilled the tea.”',
  });
  assert.deepEqual(stats.recapAwards(group, []), []);
  const one = stats.recapAwards({ plays: [on(1, ['Sam', 'Lee', 'Kim'])], ratings: [] }, [on(1, ['Sam', 'Lee', 'Kim'])]);
  assert.deepEqual(one.map(({ title }) => title), ['Top of the table']);

  const four = ['Sam', 'Lee', 'Kim', 'Ann'];
  const together = (game, day, players = four, note = '') => play(game, players, players.length, { date: `2026-02-0${day}`, places: [], note });
  const tied = [together('Azul', 1), together('Zoo', 2), together('Azul', 3), together('Zoo', 4, four, `${'x'.repeat(156)}🎲 and more`)];
  const shared = Object.fromEntries(stats.recapAwards({ plays: tied, ratings: [] }, tied).map(({ title, headline, words }) => [title, `${headline}: ${words}`]));
  assert.equal(shared['Top of the table'], '4 players tied: 4 wins each');
  assert.equal(shared['Most played'], 'Azul and Zoo: 2 times each');
  assert.equal(shared['One for the books'], `Zoo: “${'x'.repeat(156)}🎲…”`);

  // Playing the most isn't being there most of the time.
  const pairs = [['A', 'B'], ['A', 'C'], ['A', 'D'], ['E', 'F'], ['G', 'H'], ['I', 'J'], ['K', 'L']].map((players, day) => together('Go', day + 1, players));
  const titles = plays => stats.recapAwards({ plays, ratings: [] }, plays).map(({ title }) => title);
  assert.ok(!titles(pairs).includes('Always at the table'));
  assert.ok(titles(pairs.slice(0, 6)).includes('Always at the table'));
});

test('people who haven’t played yet are players too, once each, and stay out of the standings', () => {
  const group = {
    plays: [play('Azul', ['Sam', 'Kim'])],
    games: [{ name: 'root', tags: [], listed: 'Root' }],
    players: [{ name: 'Lee' }, { name: 'sam' }],
    owners: [{ game: 'azul', name: 'LEE' }, { game: 'root', name: 'Lee' }, { game: 'root', name: 'Max' }],
    ratings: [{ game: 'azul', player: 'lee', stars: 3 }, { game: 'azul', player: 'gone', stars: 5 }],
  };
  assert.deepEqual(stats.playersOf(group).map(({ name, plays }) => [name, plays]), [['Sam', 1], ['Kim', 1], ['Lee', 0], ['Max', 0]]);
  assert.deepEqual(stats.ownersOf(group, 'Azul'), ['Lee']);
  assert.deepEqual(stats.ownedGames(group, 'lee'), ['Azul', 'Root']);
  assert.deepEqual(stats.ratingsOf(group, 'Azul'), [{ name: 'Lee', stars: 3 }]);
  assert.equal(stats.standings(group.plays).length, 2);
  assert.deepEqual(stats.playersOf({ plays: group.plays, games: [] }).length, 2); // From an older server.
});

test('an evening lasts until 5 in the morning', () => {
  const at = (day, hour) => new Date(2026, 1, day, hour, 30);
  assert.equal(stats.eveningAt(at(27, 20)), '2026-02-27');
  assert.equal(stats.eveningAt(at(28, 4)), '2026-02-27');
  assert.equal(stats.eveningAt(at(28, 5)), '2026-02-28');
  for (const [day, hour] of [[27, 20], [28, 4]]) assert.equal(stats.eveningEnd(at(day, hour)).getTime(), new Date(2026, 1, 28, 5).getTime());
  const evening = (date, time) => stats.eveningOf({ changes: [{ play: 'Azul', kind: 'logged', at: time.toISOString() }] }, play('Azul', ['Sam'], 1, { date }));
  assert.equal(evening('2026-02-28', at(28, 1)), '2026-02-27'); // Logged after midnight.
  assert.equal(evening('2026-02-28', at(28, 21)), '2026-02-28');
  assert.equal(evening('2026-02-20', at(28, 1)), '2026-02-20'); // An older game, logged late.
  assert.equal(stats.eveningOf({}, play('Azul', ['Sam'])), '2026-02-28'); // Nobody knows when it was logged.
});

test('the recap of an evening says who won, what was played and which titles changed hands', () => {
  const old = [play('Azul', ['Sam', 'Kim']), play('Go', ['Lee', 'Kim'], 2), play('Root', ['Sam', 'Kim'])];
  const tonight = [play('Azul', ['Kim', 'Sam']), play('Go', ['Kim', 'Lee']), play('Root', ['Kim', 'Sam'], 2, { note: 'Close one.' }), play('Uno', ['Kim', 'Sam'])];
  const recap = (plays, before = old) => stats.nightAwards({ plays: [...before, ...plays] }, plays, ({ winners }) => `${winners[0]} won`).map(({ title, headline, words }) => `${title}: ${headline}: ${words}`);
  assert.deepEqual(recap(tonight), [
    'Winner of the night: Kim: 4 wins',
    'What we played: Azul, Go, Root, and Uno: Azul: Kim won. Go: Kim won. Root: Kim won. Uno: Kim won.',
    'Azul champion: Kim: Took the title from Sam',
    'Go champion: Kim: Doesn’t share the title with Lee any more',
    'Root champion: Kim: Now shares the title with Sam',
    'One for the books: Root: “Close one.”',
  ]);
  assert.deepEqual(recap([play('Azul', ['Sam', 'Kim'])]), ['Winner of the night: Sam: 1 win', 'What we played: Azul: Sam won.']); // Sam still has it.
  assert.deepEqual(recap([]), []);
});
