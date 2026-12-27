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
