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
  { id: game, game, date: '2026-02-28', players, winners: players.slice(0, winners), team: '', scores: [], ...more }
);

test('games are counted once whatever their capitals', () => {
  const plays = [play('Azul', ['Sam', 'Kim']), play('Wingspan', ['Kim', 'Sam']), play('azul', ['Kim', 'Sam'], 1, { date: '2026-03-01' })];
  assert.deepEqual(stats.gamesPlayed(plays), [{ name: 'Azul', plays: 2, last: '2026-03-01' }, { name: 'Wingspan', plays: 1, last: '2026-02-28' }]);
});

test('past games are suggested from part of a name, and through typos', () => {
  const plays = ['Ticket to Ride', 'Wingspan', 'The Crew', 'Orléans', 'Go', 'Azul', 'Catan', '7 Wonders'].map(game => play(game, ['Sam']));
  const suggest = typed => stats.matchingGames(plays, typed);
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
  assert.deepEqual(stats.matchingGames([...plays, play('Go Fish', ['Sam']), play('Go Fish', ['Sam']), play('Argo', ['Sam'])], 'go'), ['Go Fish', 'Go', 'Argo']);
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
