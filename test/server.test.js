const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');

// Runs the real app in Cloudflare's local runtime, with its own empty database.
// The tests share it, so each one makes its own group.
const root = path.join(__dirname, '..');
const wrangler = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boardmania-'));
const options = { cwd: root, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } };
let server;
let address;

async function start() {
  server = spawn(process.execPath, [wrangler, 'dev', '--port', '0', '--inspector-port', '0', '--persist-to', dataDir], { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  address = await new Promise((resolve, reject) => {
    const read = chunk => {
      output += chunk;
      const ready = output.match(/Ready on (http:\/\/[^\s]+)/);
      if (ready) resolve(ready[1]);
    };
    server.stdout.on('data', read);
    server.stderr.on('data', read);
    server.once('exit', () => reject(new Error(`The app didn't start.\n${output}`)));
  });
}

async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  server.kill();
  await once(server, 'exit');
}

async function request(url, method = 'GET', body, headers = {}) {
  const response = await fetch(address + url, {
    method, headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!url.includes('/plays')) return { status: response.status, data };
  const { changes, ...play } = data; // Who logged and changed it comes along with a saved game.
  return { status: response.status, data: play, changes };
}

async function newGroup() {
  const { data } = await request('/api/groups', 'POST', { name: 'The Table' });
  return `/api/groups/${data.id}`;
}

before(async () => {
  execFileSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', dataDir], { ...options, stdio: 'pipe' });
  await start();
});

after(async () => {
  await stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('shared groups persist plays and validate changes', async () => {
  assert.equal((await request('/api/groups', 'POST', { name: '  ' })).status, 400);
  const created = await request('/api/groups', 'POST', { name: 'The Table' });
  assert.equal(created.status, 201);
  const group = `/api/groups/${created.data.id}`;
  assert.equal((await request(group)).data.name, 'The Table');
  assert.equal((await request('/api/groups/' + '0'.repeat(48))).status, 404);
  assert.equal((await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-30', players: ['Alex'] })).status, 400);
  assert.equal((await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-28', players: ['Alex', 'alex'] })).status, 400);
  assert.equal((await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-28', players: ['Alex'], winner: 'Sam' })).status, 400);
  assert.equal((await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-28', players: ['Alex'] }, { Origin: 'https://example.com' })).status, 403);
  const play = await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-28', players: ['Alex', 'Sam'], winner: 'Sam' });
  assert.equal(play.status, 201);
  await stop();
  await start();
  assert.deepEqual((await request(group)).data.plays, [play.data]);
  assert.equal((await request(`${group}/plays/${play.data.id}`, 'DELETE')).status, 200);
  assert.deepEqual((await request(group)).data.plays, []);
});

test('a wrong address or a broken request gets an error the page can show', async () => {
  assert.equal((await request('/api/nothing')).status, 404);
  const send = body => fetch(`${address}/api/groups`, { method: 'POST', body });
  assert.equal((await send('{')).status, 400);
  assert.equal((await send(JSON.stringify({ name: 'x'.repeat(20000) }))).status, 413);
  assert.equal((await request('/api/groups', 'POST', { name: 'Still here' })).status, 201);
});

test('sending the same game again updates it in place instead of adding a copy', async () => {
  const group = await newGroup();
  const chess = { id: 'a1'.repeat(12), game: 'Chess', date: '2026-02-28', players: ['Alex', 'Sam'], winner: 'Sam' };
  const { winner, ...rest } = chess;
  const saved = { ...rest, winners: ['Sam'], team: '', scores: [], places: [2, 1], note: '' };
  assert.deepEqual((await request(`${group}/plays`, 'POST', chess)).data, saved);
  const { data: azul } = await request(`${group}/plays`, 'POST', { ...chess, id: undefined, game: 'Azul' });
  assert.equal((await request(`${group}/plays`, 'POST', { ...chess, winner: 'Alex' })).status, 201);
  assert.deepEqual((await request(group)).data.plays, [{ ...saved, winners: ['Alex'], places: [1, 2] }, azul]);
  for (const bad of ['nope', 7, '']) assert.equal((await request(`${group}/plays`, 'POST', { ...chess, id: bad })).status, 400);
});

test('games logged at the same moment are all kept', async () => {
  const group = await newGroup();
  const games = Array.from({ length: 10 }, (_, index) => `Game ${index}`);
  await Promise.all(games.map(game => request(`${group}/plays`, 'POST', { game, date: '2026-02-28', players: ['Alex'] })));
  assert.deepEqual((await request(group)).data.plays.map(play => play.game).sort(), games);
});

test('one group can’t see or remove another group’s games', async () => {
  const [ours, theirs] = [await newGroup(), await newGroup()];
  const { data: play } = await request(`${ours}/plays`, 'POST', { game: 'Chess', date: '2026-02-28', players: ['Alex'] });
  assert.equal((await request(`${theirs}/plays/${play.id}`, 'DELETE')).status, 404);
  assert.deepEqual((await request(theirs)).data.plays, []);
  assert.deepEqual((await request(ours)).data.plays, [play]);
});

test('a game can end in a tie, a team win or loss, or no winner, with optional scores', async () => {
  const group = await newGroup();
  const log = details => request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam', 'Kim'], ...details });

  const tie = await log({ winners: ['Alex', 'Sam'], scores: [40, 40, -2.5] });
  assert.equal(tie.status, 201);
  assert.deepEqual([tie.data.winners, tie.data.team, tie.data.scores], [['Alex', 'Sam'], '', [40, 40, -2.5]]);
  const won = (await log({ team: 'won' })).data;
  assert.deepEqual([won.winners, won.team], [['Alex', 'Sam', 'Kim'], 'won']);
  const side = (await log({ team: 'side', winners: ['Kim', 'Alex'], scores: [5, 7, 4] })).data;
  assert.deepEqual([side.winners, side.team, side.places], [['Kim', 'Alex'], 'side', []]);
  assert.equal((await log({ team: 'side', winners: ['Kim', 'Alex', 'Sam'] })).data.team, 'won'); // Nobody was left to beat.
  const lost = (await log({ team: 'lost', winners: ['Sam'] })).data;
  assert.deepEqual([lost.winners, lost.team], [[], 'lost']);
  const nobody = (await log({ winners: [], scores: [null, null, null] })).data;
  assert.deepEqual([nobody.winners, nobody.team, nobody.scores], [[], '', []]);
  assert.deepEqual((await log({ winners: ['Kim'], scores: [null, 0, 12] })).data.scores, [null, 0, 12]);

  for (const bad of [
    { winners: ['Lee'] }, { winners: ['Sam', 'Sam'] }, { team: 'drew' }, { team: 1 },
    { team: 'side', winners: ['Sam'] }, { team: 'side', winners: [] }, { team: 'side', winners: ['Sam', 'Lee'] },
    { scores: [1, 2] }, { scores: ['1', 2, 3] }, { scores: [1e10, 2, 3] }, { scores: 'high' },
  ]) assert.equal((await log(bad)).status, 400, JSON.stringify(bad));
});

test('a group can get a new name, and its links keep working', async () => {
  const group = await newGroup();
  const other = await newGroup();
  await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] });
  const { data: start } = await request(group);
  const watch = `/api/groups/${start.viewKey}`;

  const saved = await request(`${group}/rename`, 'POST', { name: '  Thursday “Ö” crew ' });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, { ...start, name: 'Thursday “Ö” crew' });
  assert.deepEqual((await request(group)).data, saved.data);
  assert.equal((await request(watch)).data.name, 'Thursday “Ö” crew');
  assert.equal((await request(other)).data.name, 'The Table');

  for (const name of ['  ', undefined, 7]) assert.equal((await request(`${group}/rename`, 'POST', { name })).status, 400);
  assert.equal((await request(`${watch}/rename`, 'POST', { name: 'Mine' })).status, 403);
  assert.equal((await request(group)).data.name, 'Thursday “Ö” crew');
  assert.equal((await request(`${group}/rename`, 'POST', { name: 'x'.repeat(80) })).data.name.length, 60);

  // A replaced link can't rename it any more, and the new one can.
  const key = randomBytes(24).toString('hex');
  await request(`${group}/new-link`, 'POST', { key });
  assert.equal((await request(`${group}/rename`, 'POST', { name: 'Old link' })).status, 404);
  assert.equal((await request(`/api/groups/${key}/rename`, 'POST', { name: 'New link' })).data.name, 'New link');
});

test('renaming a player updates every game, and two entries can be merged', async () => {
  const [group, other] = [await newGroup(), await newGroup()];
  const rename = (from, to, merge) => request(`${group}/rename-player`, 'POST', { from, to, merge });
  const log = (players, details) => request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players, ...details });
  await log(['Sam', 'Kim'], { winners: ['Sam'], scores: [9, 4] });
  await log(['kim', 'Samuel'], { winners: ['Samuel'] });
  await log(['Lee'], { winners: [] });
  await request(`${other}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Samuel'] });
  const people = data => data.plays.map(play => [play.players, play.winners]);

  const renamed = await rename('Kim', 'Kimberly');
  assert.equal(renamed.status, 200);
  assert.deepEqual(people(renamed.data), [[['Sam', 'Kimberly'], ['Sam']], [['Kimberly', 'Samuel'], ['Samuel']], [['Lee'], []]]);
  assert.deepEqual(renamed.data.plays[0].scores, [9, 4]);
  assert.equal((await rename('Lee', 'lee')).status, 200); // Only the capitals changed.

  assert.equal((await rename('Samuel', 'Sam')).status, 409);
  assert.equal((await rename('Kimberly', 'Sam', true)).status, 409); // They played each other.
  const merged = await rename('Samuel', 'Sam', true);
  assert.equal(merged.status, 200);
  assert.deepEqual(people(merged.data), [[['Sam', 'Kimberly'], ['Sam']], [['Kimberly', 'Sam'], ['Sam']], [['lee'], []]]);
  assert.deepEqual((await request(group)).data, merged.data);

  assert.deepEqual((await request(other)).data.plays[0].players, ['Samuel']); // Other groups keep their names.

  assert.equal((await rename('Samuel', 'Sam', true)).status, 404);
  assert.equal((await rename('Sam', ' ')).status, 400);
  assert.equal((await request(`${group}/rename-player`)).status, 404);
});

test('renaming works for a player with hundreds of games', async () => {
  const group = await newGroup();
  const games = Array.from({ length: 300 }, (_, index) => `Game ${index}`);
  for (let at = 0; at < games.length; at += 50) {
    await Promise.all(games.slice(at, at + 50).map(game => request(`${group}/plays`, 'POST', { game, date: '2026-02-28', players: ['Sam', 'Kim'], winners: ['Sam'] })));
  }
  const { status, data } = await request(`${group}/rename-player`, 'POST', { from: 'Sam', to: 'Samuel' });
  assert.equal(status, 200);
  assert.equal(data.plays.length, 300);
  assert.ok(data.plays.every(play => play.players[0] === 'Samuel' && play.winners[0] === 'Samuel'));
});

test('a logged game can be changed, with the same checks as a new one', async () => {
  const group = await newGroup();
  const plays = `${group}/plays`;
  const chess = { game: 'Chess', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'], team: '', scores: [], places: [], note: '' };
  const { data: first } = await request(plays, 'POST', chess);
  const { data: second } = await request(plays, 'POST', chess);

  const fixed = { game: 'Azul', date: '2026-02-27', players: ['Alex', 'Kim'], winners: ['Alex', 'Kim'], team: '', scores: [30, 30], places: [1, 1], note: '' };
  const changed = await request(`${plays}/${first.id}`, 'PUT', fixed);
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.data, { id: first.id, ...fixed });
  assert.deepEqual((await request(group)).data.plays, [changed.data, second]); // It keeps its place.

  for (const bad of [{ game: '' }, { date: '2026-02-30' }, { players: [] }, { winners: ['Sam'] }, { scores: [1] }]) {
    assert.equal((await request(`${plays}/${first.id}`, 'PUT', { ...fixed, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await request(`${await newGroup()}/plays/${first.id}`, 'PUT', fixed)).status, 404); // Not from another group.
  await request(`${plays}/${second.id}`, 'DELETE');
  assert.equal((await request(`${plays}/${second.id}`, 'PUT', fixed)).status, 404); // A removed game stays removed.
  assert.deepEqual((await request(group)).data.plays, [changed.data]);
});

test('games logged before ties and scores still show correctly', async () => {
  const group = await newGroup();
  const old = { game: 'Chess', date: '2026-02-28', players: ['Alex', 'Sam'] };
  const row = (id, winner) => `('${group.split('/').at(-1)}', '${id}', '${JSON.stringify({ ...old, winner })}')`;
  await stop();
  execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', '--persist-to', dataDir, '--command',
    `INSERT INTO plays (group_id, id, details) VALUES ${row('a1'.repeat(12), 'Sam')}, ${row('b2'.repeat(12), '')}`], { ...options, stdio: 'pipe' });
  await start();
  assert.deepEqual((await request(group)).data.plays, [
    { id: 'a1'.repeat(12), ...old, winners: ['Sam'], team: '', scores: [], places: [2, 1], note: '' },
    { id: 'b2'.repeat(12), ...old, winners: [], team: '', scores: [], places: [], note: '' },
  ]);
});

test('tags belong to a game and can come with a new play or be changed later', async () => {
  const group = await newGroup();
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] };
  const games = async () => (await request(group)).data.games;
  assert.deepEqual(await games(), []);
  const { data: play } = await request(`${group}/plays`, 'POST', { ...azul, tags: [' Tiles ', 'tiles', 'Strategy', ''] });
  assert.equal(play.tags, undefined); // They aren't part of the play.
  assert.deepEqual(await games(), [{ name: 'azul', tags: ['Tiles', 'Strategy'] }]);
  await request(`${group}/plays`, 'POST', { ...azul, game: 'AZUL' }); // Logging it again leaves them alone.
  assert.deepEqual(await games(), [{ name: 'azul', tags: ['Tiles', 'Strategy'] }]);

  const changed = await request(`${group}/tags`, 'PUT', { game: 'azul', tags: ['Abstract'] });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.data, (await request(group)).data);
  assert.deepEqual(changed.data.games, [{ name: 'azul', tags: ['Abstract'] }]);
  await request(`${group}/plays/${play.id}`, 'PUT', { ...azul, game: 'Catan', tags: ['Trading'] });
  assert.deepEqual(await games(), [{ name: 'azul', tags: ['Abstract'] }, { name: 'catan', tags: ['Trading'] }]);

  // A friend tagged it first, so what someone picked while logging doesn't replace that.
  await request(`${group}/plays`, 'POST', { ...azul, id: play.id, tags: ['Party'] });
  await request(`${group}/plays/${play.id}`, 'PUT', { ...azul, tags: ['Party'] });
  assert.deepEqual((await games())[0], { name: 'azul', tags: ['Abstract'] });
  await request(`${group}/tags`, 'PUT', { game: 'Azul', tags: [] });
  await request(`${group}/plays`, 'POST', { ...azul, id: play.id, tags: ['Party'] });
  assert.deepEqual((await games())[0], { name: 'azul', tags: ['Party'] });

  for (const bad of [{ game: '', tags: [] }, { game: 'Azul' }, { game: 'Azul', tags: 'Party' }, { game: 'Azul', tags: [...'abcdefghi'] }]) {
    assert.equal((await request(`${group}/tags`, 'PUT', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await request(`${group}/plays`, 'POST', { ...azul, tags: 'Party' })).status, 400);
  assert.equal((await request(group)).data.plays.length, 2); // A bad request saves nothing.
  assert.deepEqual((await request(await newGroup())).data.games, []);
});

test('a game remembers that the lowest score wins', async () => {
  const group = await newGroup();
  const games = async () => (await request(group)).data.games;
  const golf = { game: 'Golf', date: '2026-02-28', players: ['Alex', 'Sam', 'Kim'], winners: ['Alex'], scores: [70, 90, 80] };
  const { data: play } = await request(`${group}/plays`, 'POST', { ...golf, lowestWins: true });
  assert.deepEqual(play.places, [1, 3, 2]);
  assert.equal(play.lowestWins, undefined); // It belongs to the game, not to the play.
  assert.deepEqual(await games(), [{ name: 'golf', tags: [], lowestWins: true }]);

  // It stays through anything that doesn't mention it.
  await request(`${group}/plays`, 'POST', { ...golf, tags: ['Sport'] });
  await request(`${group}/tags`, 'PUT', { game: 'golf', tags: ['Outside'] });
  assert.deepEqual(await games(), [{ name: 'golf', tags: ['Outside'], lowestWins: true }]);
  await request(`${group}/rename-game`, 'POST', { from: 'Golf', to: 'Mini golf' });
  assert.deepEqual(await games(), [{ name: 'mini golf', tags: ['Outside'], lowestWins: true }]);

  await request(`${group}/plays/${play.id}`, 'PUT', { ...golf, game: 'Mini golf', lowestWins: false });
  assert.deepEqual(await games(), [{ name: 'mini golf', tags: ['Outside'] }]);
  const changed = await request(`${group}/edit-game`, 'POST', { from: 'Mini golf', to: 'Golf', lowestWins: true });
  assert.deepEqual(changed.data.games, [{ name: 'golf', tags: ['Outside'], lowestWins: true }]);

  // It can be said before the game is played. Once it has been, a friend adding the same game doesn't undo it.
  const add = lowestWins => request(`${group}/add-game`, 'POST', { game: 'Hearts', owners: ['Sam'], lowestWins });
  await add(true);
  assert.deepEqual((await add(false)).data.games[1], { name: 'hearts', tags: [], listed: 'Hearts', lowestWins: true });

  assert.equal((await add('yes')).status, 400);
  assert.equal((await request(`${group}/edit-game`, 'POST', { from: 'Golf', to: 'Golf', lowestWins: 1 })).status, 400);
  assert.equal((await request(`${group}/plays`, 'POST', { ...golf, lowestWins: 'yes' })).status, 400);
  assert.equal((await request(`${group}/plays/${play.id}`, 'PUT', { ...golf, lowestWins: null })).status, 400);
});

test('a game can be on the list before it is played, and come off again', async () => {
  const group = await newGroup();
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] };
  const add = game => request(`${group}/add-game`, 'POST', { game, owners: ['Sam'] });
  const remove = game => request(`${group}/remove-game`, 'POST', { game });
  const added = await add(' Root ');
  assert.equal(added.status, 200);
  assert.deepEqual(added.data, (await request(group)).data);
  assert.deepEqual(added.data.games, [{ name: 'root', tags: [], listed: 'Root' }]);
  assert.deepEqual((await add('ROOT')).data.games, added.data.games); // Once is enough.
  await request(`${group}/tags`, 'PUT', { game: 'Root', tags: ['War'] });
  assert.deepEqual((await request(group)).data.games, [{ name: 'root', tags: ['War'], listed: 'Root' }]);
  assert.deepEqual((await remove('root')).data.games, [{ name: 'root', tags: ['War'] }]);
  assert.deepEqual((await add('Root')).data.games, [{ name: 'root', tags: ['War'], listed: 'Root' }]);

  // A game that was played keeps its tags and plays, whether it's added or taken off.
  const { data: play } = await request(`${group}/plays`, 'POST', { ...azul, tags: ['Tiles'] });
  assert.deepEqual((await add('azul')).data.games[0], { name: 'azul', tags: ['Tiles'], listed: 'azul' });
  const { data: after } = await remove('Azul');
  assert.deepEqual(after.games[0], { name: 'azul', tags: ['Tiles'] });
  assert.deepEqual(after.plays, [play]);

  // A misspelled one moves to its right name when its play is corrected. Correcting to another game leaves it.
  const listed = async () => (await request(group)).data.games.flatMap(entry => entry.listed ?? []);
  await add('Wingspam');
  const { data: wing } = await request(`${group}/plays`, 'POST', { ...azul, game: 'Wingspam' });
  await request(`${group}/plays/${wing.id}`, 'PUT', { ...azul, game: 'Catan' });
  assert.deepEqual(await listed(), ['Root', 'Wingspam']);
  await request(`${group}/plays/${wing.id}`, 'PUT', { ...azul, game: 'Wingspam' });
  await request(`${group}/plays/${wing.id}`, 'PUT', { ...azul, game: 'Wingspan', misspelled: true });
  assert.deepEqual(await listed(), ['Root', 'Wingspan']);

  for (const path of ['add-game', 'remove-game']) {
    for (const bad of [{}, { game: ' ' }, { game: 7 }]) assert.equal((await request(`${group}/${path}`, 'POST', bad)).status, 400);
  }
  assert.deepEqual((await request(await newGroup())).data.games, []);
});

test('a game can have several owners, who keep it through a new name', async () => {
  const group = await newGroup();
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] };
  const set = (game, add, remove) => request(`${group}/owners`, 'PUT', { game, add, remove });
  const owners = async () => (await request(group)).data.owners.map(({ game, name }) => `${game}: ${name}`);
  assert.deepEqual(await owners(), []);
  const { data: play } = await request(`${group}/plays`, 'POST', azul);
  const saved = await set('Azul', ['Sam', 'Lee', 'sam']); // Lee hasn't played yet.
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, (await request(group)).data);
  assert.deepEqual(await owners(), ['azul: Lee', 'azul: Sam']);
  assert.equal(saved.data.games[0].listed, 'Azul'); // So it stays when its last play is removed.
  assert.equal((await set('Root', ['Alex'])).status, 404); // It isn't on the list.
  await request(`${group}/add-game`, 'POST', { game: 'Root', owners: ['Alex'] });
  await set('Azul', ['Alex'], ['LEE']);
  assert.deepEqual(await owners(), ['azul: Alex', 'azul: Sam', 'root: Alex']);

  const rename = (from, to, merge) => request(`${group}/rename-player`, 'POST', { from, to, merge });
  await rename('Sam', 'SAM');
  assert.deepEqual(await owners(), ['azul: Alex', 'azul: SAM', 'root: Alex']);
  await rename('SAM', 'Samuel');
  assert.deepEqual(await owners(), ['azul: Alex', 'azul: Samuel', 'root: Alex']);
  await request(`${group}/plays`, 'POST', { ...azul, players: ['Alexandra'], winners: [] });
  await set('Azul', ['Alexandra']);
  assert.equal((await rename('Alex', 'Alexandra', true)).status, 200);
  assert.deepEqual(await owners(), ['azul: Alexandra', 'azul: Samuel', 'root: Alexandra']);

  // A misspelled game takes its owners along.
  const { data: wing } = await request(`${group}/plays`, 'POST', { ...azul, game: 'Wingspam' });
  await set('Wingspam', ['Kim']);
  await request(`${group}/plays/${wing.id}`, 'PUT', { ...azul, game: 'Wingspan', misspelled: true });
  assert.deepEqual((await owners()).at(-1), 'wingspan: Kim');
  assert.equal((await owners()).length, 4);

  // Also when it's only there because it was played.
  await request(`${group}/remove-game`, 'POST', { game: 'Wingspan' });
  await request(`${group}/plays/${wing.id}`, 'PUT', { ...azul, game: 'Wingspam', misspelled: true });
  assert.deepEqual((await owners()).at(-1), 'wingspam: Kim');
  // Kim never played, but is someone else until they say otherwise.
  assert.equal((await rename('Samuel', 'Kim')).status, 409);
  assert.equal((await rename('Samuel', 'Kim', true)).status, 200);
  assert.deepEqual(await owners(), ['azul: Alexandra', 'azul: Kim', 'root: Alexandra', 'wingspam: Kim']);
  await request(`${group}/remove-game`, 'POST', { game: 'Root' }); // Nobody played it, so its owners go too.
  assert.deepEqual(await owners(), ['azul: Alexandra', 'azul: Kim', 'wingspam: Kim']);

  assert.equal((await set('Azul')).status, 200);
  for (const bad of [{}, { game: 'Azul', add: 'Sam' }, { game: 'Azul', remove: 7 }, { game: 'Azul', add: Array(21).fill('Sam') }]) {
    assert.equal((await request(`${group}/owners`, 'PUT', bad)).status, 400, JSON.stringify(bad));
  }
  assert.ok((await request(group)).data.plays.some(({ id }) => id === play.id));
  assert.deepEqual((await request(await newGroup())).data.owners, []);
});

test('someone can be a player before they play, and come off again', async () => {
  const group = await newGroup();
  const add = (...names) => request(`${group}/add-players`, 'POST', { names });
  const remove = name => request(`${group}/remove-player`, 'POST', { name });
  const rename = (from, to, merge) => request(`${group}/rename-player`, 'POST', { from, to, merge });
  const players = async () => (await request(group)).data.players.map(({ name }) => name);
  assert.deepEqual(await players(), []);
  const added = await add(' Sam ', 'Alex');
  assert.equal(added.status, 200);
  assert.deepEqual(added.data, (await request(group)).data);
  assert.deepEqual((await add('SAM', 'Kim')).data.players, [{ name: 'Sam' }, { name: 'Alex' }, { name: 'Kim' }]); // In the order they were added, once each.

  // They can have a piece and rate games like anyone else, and it all follows a new name.
  await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Lee', 'Jo'], winners: ['Lee'] });
  await request(`${group}/owners`, 'PUT', { game: 'Azul', add: ['Kim', 'Max'] });
  assert.equal((await request(`${group}/piece`, 'PUT', { name: 'Kim', color: 1, shape: 5 })).status, 200);
  assert.equal((await request(`${group}/piece`, 'PUT', { name: 'Lee', color: 1, shape: 5 })).status, 409);
  assert.equal((await request(`${group}/rating`, 'PUT', { name: 'Kim', game: 'Azul', stars: 4 })).status, 200);
  const renamed = (await rename('Kim', 'Kimberly')).data;
  assert.deepEqual(renamed.players.at(-1), { name: 'Kimberly' });
  assert.deepEqual(renamed.pieces, [{ name: 'kimberly', color: 1, shape: 5 }]);
  assert.deepEqual(renamed.ratings, [{ game: 'azul', player: 'kimberly', stars: 4 }]);
  assert.deepEqual(renamed.owners, [{ game: 'azul', name: 'Kimberly' }, { game: 'azul', name: 'Max' }]);
  assert.equal((await rename('Max', 'Maxine')).status, 200); // Someone who only owns a game is a player too.

  // Joining two people needs a yes, whichever of them has played.
  assert.equal((await rename('Alex', 'Lee')).status, 409);
  assert.equal((await rename('Jo', 'Sam')).status, 409);
  assert.equal((await rename('Alex', 'Lee', true)).status, 200);
  const joined = (await rename('Jo', 'Sam', true)).data;
  assert.deepEqual(joined.plays[0].players, ['Lee', 'Sam']);
  assert.deepEqual(joined.players, [{ name: 'Sam' }, { name: 'Lee' }, { name: 'Kimberly' }]);
  assert.equal((await rename('Alex', 'Ann')).status, 404);

  // Taking someone off clears what was theirs, unless they have played.
  const { data: gone } = await remove('kimberly');
  assert.deepEqual(gone.players, [{ name: 'Sam' }, { name: 'Lee' }]);
  assert.deepEqual([gone.pieces, gone.ratings], [[], []]);
  assert.deepEqual(gone.owners, [{ game: 'azul', name: 'Maxine' }]);
  assert.deepEqual((await remove('Sam')).data, gone);
  assert.deepEqual((await remove('Maxine')).data.owners, []);
  assert.equal((await rename('Kimberly', 'Kim')).status, 404);

  for (const bad of [{}, { names: [] }, { names: [' ', 7] }, { names: 'Sam' }, { names: Array(21).fill('Sam') }]) assert.equal((await request(`${group}/add-players`, 'POST', bad)).status, 400);
  for (const bad of [{}, { name: ' ' }]) assert.equal((await request(`${group}/remove-player`, 'POST', bad)).status, 400);
  assert.deepEqual((await request(await newGroup())).data.players, []);
});

test('renaming a game updates every play, and everything else about it follows', async () => {
  const group = await newGroup();
  const other = await newGroup();
  const play = { game: 'Catan', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'], scores: [7, 10.5], note: 'Close!' };
  const rename = (from, to) => request(`${group}/rename-game`, 'POST', { from, to });
  const read = async () => (await request(group)).data;
  await request(`${other}/plays`, 'POST', play);
  await request(`${group}/plays`, 'POST', { ...play, tags: ['Strategy'] });
  await request(`${group}/plays`, 'POST', { ...play, game: 'CATAN' });
  await request(`${group}/plays`, 'POST', { ...play, game: 'Azul' });
  await request(`${group}/rating`, 'PUT', { game: 'Catan', name: 'Sam', stars: 4 });
  await request(`${group}/owners`, 'PUT', { game: 'Catan', add: ['Alex'] });
  const start = await read();

  // Another game's name is refused, and nothing changes.
  const taken = await rename('Catan', 'AZUL');
  assert.equal(taken.status, 409);
  assert.match(taken.data.error, /already have AZUL/);
  assert.equal((await rename('Root', 'Everdell')).status, 404);
  assert.equal((await rename('Catan', ' ')).status, 400);
  assert.deepEqual(await read(), start);

  const saved = await rename('catan', 'Die Siedler: “Ö”');
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, await read());
  assert.deepEqual(saved.data.plays, start.plays.map(entry => (entry.game === 'Azul' ? entry : { ...entry, game: 'Die Siedler: “Ö”' })));
  assert.deepEqual(saved.data.games, [{ name: 'die siedler: “ö”', tags: ['Strategy'], listed: 'Die Siedler: “Ö”' }]);
  assert.deepEqual(saved.data.ratings, [{ game: 'die siedler: “ö”', player: 'sam', stars: 4 }]);
  assert.deepEqual(saved.data.owners, [{ game: 'die siedler: “ö”', name: 'Alex' }]);
  assert.equal((await request(other)).data.plays[0].game, 'Catan');

  // Only the capitals, which JavaScript and the database don't lower the same way.
  const capitals = (await rename('die siedler: “ö”', 'DIE SIEDLER: “Ö”')).data;
  assert.equal(capitals.plays[0].game, 'DIE SIEDLER: “Ö”');
  assert.equal(capitals.games[0].listed, 'DIE SIEDLER: “Ö”');
  assert.equal(capitals.ratings.length + capitals.owners.length, 2);

  // A game nobody has played can be renamed, and its new name is then taken.
  await request(`${group}/add-game`, 'POST', { game: 'Rot', owners: ['Alex'] });
  assert.ok((await rename('Rot', 'Root')).data.games.some(({ listed }) => listed === 'Root'));
  assert.equal((await rename('Azul', 'root')).status, 409);

  // Types left behind by a game that's gone fill a gap, but don't replace any.
  await request(`${group}/tags`, 'PUT', { game: 'Everdell', tags: ['Cards'] });
  assert.deepEqual((await rename('Root', 'Everdell')).data.games.find(({ name }) => name === 'everdell'), { name: 'everdell', tags: ['Cards'], listed: 'Everdell' });
  await request(`${group}/tags`, 'PUT', { game: 'Chess', tags: ['Party'] });
  assert.deepEqual((await rename('Everdell', 'Chess')).data.games.find(({ name }) => name === 'chess').tags, ['Cards']);

  const { data: { viewKey } } = await request(group);
  assert.equal((await request(`/api/groups/${viewKey}/rename-game`, 'POST', { from: 'Azul', to: 'Azul 2' })).status, 403);
});

test('a game’s name, types and owners are saved together or not at all', async () => {
  const group = await newGroup();
  const play = { game: 'Catan', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] };
  const edit = body => request(`${group}/edit-game`, 'POST', body);
  const read = async () => (await request(group)).data;
  await request(`${group}/plays`, 'POST', { ...play, tags: ['Dice'] });
  await request(`${group}/plays`, 'POST', { ...play, game: 'Azul' });
  await request(`${group}/owners`, 'PUT', { game: 'Catan', add: ['Alex'] });

  const saved = await edit({ from: 'Catan', to: 'Catan Junior', tags: ['Kids', 'Trading'], add: ['Lee'], remove: ['Alex'] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, await read());
  assert.equal(saved.data.plays[0].game, 'Catan Junior');
  assert.deepEqual(saved.data.games, [{ name: 'catan junior', tags: ['Kids', 'Trading'], listed: 'Catan Junior' }]);
  assert.deepEqual(saved.data.owners, [{ game: 'catan junior', name: 'Lee' }]);

  // What isn't sent stays as it is.
  assert.deepEqual((await edit({ from: 'Catan Junior', to: 'Catan Junior', add: ['Sam'] })).data.games, saved.data.games);
  const { data: untagged } = await edit({ from: 'catan junior', to: 'Catan', tags: [] });
  assert.deepEqual(untagged.games, [{ name: 'catan', tags: [], listed: 'Catan' }]);
  assert.deepEqual(untagged.owners.map(({ name }) => name), ['Lee', 'Sam']);

  // One thing wrong, and nothing is saved.
  for (const [bad, status] of [
    [{ to: 'Azul', tags: ['Party'] }, 409], [{ to: ' ', tags: ['Party'] }, 400], [{ to: 'Root', tags: 'Party' }, 400],
    [{ to: 'Root', tags: [...'abcdefghi'] }, 400], [{ to: 'Root', add: 'Sam' }, 400], [{ from: 'Root', to: 'Root', tags: ['War'] }, 404],
  ]) assert.equal((await edit({ from: 'Catan', add: ['Kim'], ...bad })).status, status, JSON.stringify(bad));
  assert.deepEqual(await read(), untagged);
});

test('a game can be added with its types and owners', async () => {
  const group = await newGroup();
  const add = body => request(`${group}/add-game`, 'POST', body);
  const root = { game: 'Root', tags: ['War', 'war', 'Strategy'], owners: ['Sam', 'Lee'] };
  const { status, data } = await add(root);
  assert.equal(status, 200);
  assert.deepEqual(data.games, [{ name: 'root', tags: ['War', 'Strategy'], listed: 'Root' }]);
  assert.deepEqual(data.owners, [{ game: 'root', name: 'Lee' }, { game: 'root', name: 'Sam' }]);
  assert.deepEqual((await add(root)).data, data); // Sent again after a lost reply.
  assert.deepEqual((await add({ ...root, game: 'root', tags: ['Party'] })).data, data); // A friend was quicker, so their types stay.

  // Types left behind by a game that was taken off give way to new ones.
  await request(`${group}/remove-game`, 'POST', { game: 'Root' });
  assert.deepEqual((await add({ ...root, tags: ['Animals'] })).data.games, [{ name: 'root', tags: ['Animals'], listed: 'Root' }]);

  for (const owners of [undefined, [], [' ']]) {
    const rejected = await add({ game: 'Azul', owners });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.data.error, 'Choose or add at least one owner.');
  }
  for (const bad of [{ tags: 'Party' }, { tags: [...'abcdefghi'] }, { owners: 'Sam' }, { owners: Array(21).fill('Sam') }]) {
    assert.equal((await add({ game: 'Azul', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await request(group)).data.games.length, 1);
});

test('places are worked out from the scores', async () => {
  const group = await newGroup();
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam', 'Kim', 'Lee'], winners: ['Sam'] };
  const { data: play } = await request(`${group}/plays`, 'POST', { ...azul, scores: [5, 9, 7, 5] });
  assert.deepEqual(play.places, [3, 1, 2, 3]); // Alex and Lee tied.
  const places = async more => {
    const { data } = await request(`${group}/plays/${play.id}`, 'PUT', { ...azul, ...more });
    assert.deepEqual((await request(group)).data.plays[0].places, data.places);
    return data.places;
  };
  assert.deepEqual(await places({ scores: [8, 9, 7, 5] }), [2, 1, 3, 4]);
  assert.deepEqual(await places({ scores: [9, 9, 7, 5] }), [2, 1, 3, 4]); // Sam won the tiebreaker.
  assert.deepEqual(await places({ scores: [9, 9, 7, 5], winners: ['Alex', 'Sam'] }), [1, 1, 3, 4]);
  assert.deepEqual(await places({ scores: [5, 1, 7, 3] }), [3, 1, 4, 2]); // Golf: the lowest wins.
  assert.deepEqual(await places({ scores: [5, 6, 7, 3] }), []); // The scores don't explain the win.
  assert.deepEqual(await places({ scores: [5, 9, null, 3] }), []);
  assert.deepEqual(await places({ places: [2, 1, 3, 4] }), []); // Nobody picks them by hand any more.
  assert.deepEqual(await places({ winners: ['Alex', 'Sam', 'Kim'] }), [1, 1, 1, 4]); // Only one place left.
  assert.deepEqual(await places({ winners: azul.players }), [1, 1, 1, 1]);
  assert.deepEqual(await places({ winners: [], scores: [5, 9, 7, 5] }), []);
  assert.deepEqual(await places({ team: 'won', scores: [5, 9, 7, 5] }), []);
  assert.deepEqual(await places({ players: ['Sam'], winners: ['Sam'], scores: [5] }), []);
});

test('places that were picked by hand stay until the scores or the winner say otherwise', async () => {
  const group = await newGroup();
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam', 'Kim', 'Lee'], winners: ['Sam'], team: '', scores: [], note: '' };
  const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map(id => id.repeat(12));
  const saved = { ...azul, places: [4, 1, 3, 2] };
  const rows = ids.map((id, index) => `('${group.split('/').at(-1)}', '${id}', '${JSON.stringify(index < 5 ? saved : { ...saved, scores: [5, 9, 7, 6] })}')`);
  await stop();
  execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', '--persist-to', dataDir, '--command',
    `INSERT INTO plays (group_id, id, details) VALUES ${rows.join(', ')}`], { ...options, stdio: 'pipe' });
  await start();
  const { data } = await request(`${group}/rename-player`, 'POST', { from: 'Lee', to: 'Leo' });
  assert.deepEqual(data.plays.map(({ places }) => places), [...Array(5).fill([4, 1, 3, 2]), [4, 1, 2, 3]]); // The scores win.
  const players = ['Alex', 'Sam', 'Kim', 'Leo'];
  const edit = async (index, more) => (await request(`${group}/plays/${ids[index]}`, 'PUT', { ...azul, players, ...more })).data.places;
  assert.deepEqual(await edit(0, { note: 'Close one' }), [4, 1, 3, 2]);
  assert.deepEqual(await edit(0, { scores: [null, 9, null, null] }), [4, 1, 3, 2]);
  assert.deepEqual(await edit(0, { scores: [8, 9, 7, 6] }), [2, 1, 3, 4]);
  assert.deepEqual(await edit(1, { players: ['Alex', 'Leo', 'Sam'] }), [3, 2, 1]); // Kim wasn't there after all.
  assert.deepEqual(await edit(2, { players: [...players, 'Robin'] }), []);
  assert.deepEqual(await edit(3, { winners: ['Kim'] }), []);
  assert.deepEqual(await edit(4, { team: 'lost' }), []);
  assert.deepEqual(await edit(5, {}), []); // The scores had already replaced them.
});

test('a play can have a note, which older pages leave alone', async () => {
  const plays = `${await newGroup()}/plays`;
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] };
  const { data: play } = await request(plays, 'POST', { ...azul, note: '  Alex dropped the bag.\nTwice. ' });
  assert.equal(play.note, 'Alex dropped the bag.\nTwice.');
  const put = async more => (await request(`${plays}/${play.id}`, 'PUT', { ...azul, ...more })).data.note;
  assert.equal(await put({ date: '2026-02-27' }), play.note);
  assert.equal(await put({ note: 'x'.repeat(600) }), 'x'.repeat(500));
  assert.equal(await put({ note: '' }), '');
});

test('what happened can be changed on its own, and the rest of the game stays', async () => {
  const group = await newGroup();
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'], scores: [20, 35], note: 'Close!' };
  const { data: play } = await request(`${group}/plays`, 'POST', { ...azul, by: 'Alex' });
  const { data: other } = await request(`${group}/plays`, 'POST', azul);
  const write = (note, by = 'Sam') => request(`${group}/plays/${play.id}`, 'PATCH', { note, by });
  const first = await write('  Alex dropped the bag.\nTwice. ');
  assert.equal(first.status, 200);
  assert.deepEqual(first.data, { ...play, note: 'Alex dropped the bag.\nTwice.' });
  assert.deepEqual(first.changes.map(({ kind, name }) => `${kind} ${name}`), ['logged Alex', 'changed Sam']);
  assert.equal((await write('Alex dropped the bag.\nTwice.')).changes.length, 2); // Saved again after a lost reply.
  assert.deepEqual((await request(group)).data.plays, [first.data, other]);
  assert.equal((await write('x'.repeat(600))).data.note, 'x'.repeat(500));
  assert.equal((await write('')).data.note, '');
  for (const bad of [undefined, null, 5]) assert.equal((await write(bad)).status, 400);
  assert.equal((await request(`${await newGroup()}/plays/${play.id}`, 'PATCH', { note: 'Hi' })).status, 404); // Not from another group.
  await request(`${group}/plays/${play.id}`, 'DELETE');
  assert.equal((await write('Hi')).status, 404);
});

test('a player can choose a piece nobody else has, and keeps it through a new name', async () => {
  const group = await newGroup();
  await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] });
  await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Kim'], winners: [] });
  const choose = (name, color, shape) => request(`${group}/piece`, 'PUT', { name, color, shape });
  const pieces = async () => (await request(group)).data.pieces;
  const saved = await choose('Alex', 2, 5);
  assert.deepEqual(saved.data.pieces, [{ name: 'alex', color: 2, shape: 5 }]);
  assert.equal((await choose('Sam', 2, 5)).status, 409);
  assert.equal((await choose('alex', 3, 4)).status, 200);
  assert.equal((await choose('Sam', 2, 5)).status, 200); // Free again.
  for (const bad of [['Alex', 8, 0], ['Alex', 0, 6], ['Alex', -1, 0], ['Alex', '1', 0], ['', 1, 1]]) assert.equal((await choose(...bad)).status, 400, bad.join());
  assert.equal((await choose('Lee', 1, 1)).status, 404);

  await request(`${group}/rename-player`, 'POST', { from: 'Alex', to: 'Alexandria' });
  assert.deepEqual(await pieces(), [{ name: 'alexandria', color: 3, shape: 4 }, { name: 'sam', color: 2, shape: 5 }]);
  await request(`${group}/rename-player`, 'POST', { from: 'alexandria', to: 'ALEXANDRIA' });
  await request(`${group}/rename-player`, 'POST', { from: 'Kim', to: 'Sam', merge: true });
  assert.deepEqual(await pieces(), [{ name: 'alexandria', color: 3, shape: 4 }, { name: 'sam', color: 2, shape: 5 }]);
  await choose('Sam', 0, 0);
  await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Lee'], winners: [] });
  await request(`${group}/rename-player`, 'POST', { from: 'Sam', to: 'Lee', merge: true });
  assert.deepEqual((await pieces())[1], { name: 'lee', color: 0, shape: 0 }); // Lee had none.

  const { data: last } = await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Gone'], winners: [] });
  await choose('Gone', 5, 5);
  assert.equal((await choose('Lee', 5, 5)).status, 409);
  await request(`${group}/plays/${last.id}`, 'DELETE');
  assert.equal((await choose('Lee', 5, 5)).status, 200); // Nobody by that name is left.

  const { data: again } = await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Gone'], winners: [] });
  await choose('Gone', 6, 5);
  await request(`${group}/plays/${again.id}`, 'DELETE');
  await request(`${group}/rename-player`, 'POST', { from: 'Lee', to: 'Gone' });
  assert.deepEqual((await pieces()).find(({ name }) => name === 'gone'), { name: 'gone', color: 5, shape: 5 }); // Lee's, not the old one.

  // Replaced in their only game by a new name, then renamed back.
  const { data: typo } = await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-03-01', players: ['Bob'], winners: [] });
  await choose('Bob', 7, 5);
  await request(`${group}/plays/${typo.id}`, 'DELETE');
  await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-03-01', players: ['Bobby'], winners: [] });
  await request(`${group}/rename-player`, 'POST', { from: 'Bobby', to: 'Bob' });
  assert.deepEqual((await pieces()).find(({ name }) => name === 'bob'), { name: 'bob', color: 7, shape: 5 });
});

test('each player has one rating per game, which follows them to a new name', async () => {
  const group = await newGroup();
  for (const players of [['Alex', 'Sam'], ['Kim']]) await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players, winners: [] });
  const rate = (name, stars, game = 'Azul') => request(`${group}/rating`, 'PUT', { name, game, stars });
  const ratings = async () => (await request(group)).data.ratings.map(({ game, player, stars }) => `${game} ${player} ${stars}`);
  assert.equal((await rate('Alex', 4)).status, 200);
  assert.deepEqual((await rate('alex', 5, 'AZUL')).data.ratings, [{ game: 'azul', player: 'alex', stars: 5 }]);
  await rate('Kim', 2);
  await rate('Sam', 3);
  await rate('Sam', 0); // Taken back.
  assert.deepEqual(await ratings(), ['azul alex 5', 'azul kim 2']);
  for (const stars of [6, -1, 2.5, '3', null]) assert.equal((await rate('Alex', stars)).status, 400);
  assert.equal((await rate('Lee', 3)).status, 404);
  assert.equal((await rate('Alex', 3, 'Catan')).status, 404);

  await request(`${group}/rename-player`, 'POST', { from: 'Kim', to: 'Kimberly' });
  assert.deepEqual(await ratings(), ['azul alex 5', 'azul kimberly 2']);
  await request(`${group}/rename-player`, 'POST', { from: 'Kimberly', to: 'Sam', merge: true });
  assert.deepEqual(await ratings(), ['azul alex 5', 'azul sam 2']); // Sam had taken theirs back.

  // A name nobody has now: its old rating gives way to a new one, and otherwise stays.
  const { data: play } = await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-01', players: ['Bob', 'Rob'], winners: [] });
  await rate('Bob', 1, 'Chess');
  await rate('Bob', 3);
  await rate('Rob', 4, 'Chess');
  await request(`${group}/plays/${play.id}`, 'DELETE');
  await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-01', players: ['Rob'], winners: [] });
  await request(`${group}/rename-player`, 'POST', { from: 'Rob', to: 'Bob' });
  assert.deepEqual((await ratings()).filter(line => line.includes('bob')), ['azul bob 3', 'chess bob 4']);
});

test('a play remembers who logged it and who changed it', async () => {
  const group = await newGroup();
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] };
  const changes = async () => (await request(group)).data.changes.map(({ play, kind, name }) => `${play.slice(0, 2)} ${kind} ${name}`);
  const first = { id: 'a1'.repeat(12), ...azul };
  await request(`${group}/plays`, 'POST', { ...first, by: 'Lee' }); // The wrong name, corrected before sending it again.
  await request(`${group}/plays`, 'POST', { ...first, by: ' Alex ' });
  await request(`${group}/plays`, 'POST', { ...first, by: 'Alex' }); // Sent again after a lost reply.
  await request(`${group}/plays`, 'POST', { id: 'b2'.repeat(12), ...azul });
  const edit = (more, by) => request(`${group}/plays/${first.id}`, 'PUT', { ...azul, ...more, by });
  await edit({}, 'Sam'); // Nothing changed.
  await edit({ winners: ['Alex'] }, 'Sam');
  await edit({ winners: ['Alex'] }, 'Sam');
  const saved = await edit({ note: 'Close one' }, 'Lee');
  assert.deepEqual(saved.changes.map(({ kind, name }) => `${kind} ${name}`), ['logged Alex', 'changed Sam', 'changed Lee']); // This game's own.
  assert.deepEqual(await changes(), ['a1 logged Alex', 'b2 logged ', 'a1 changed Sam', 'a1 changed Lee']);
  const { at } = (await request(group)).data.changes[0];
  assert.ok(Math.abs(Date.now() - Date.parse(at)) < 60000);

  await request(`${group}/rename-player`, 'POST', { from: 'Alex', to: 'ALEX' });
  await request(`${group}/rename-player`, 'POST', { from: 'Sam', to: 'Samuel' });
  assert.deepEqual(await changes(), ['a1 logged ALEX', 'b2 logged ', 'a1 changed Samuel', 'a1 changed Lee']);
  await request(`${group}/plays/${first.id}`, 'DELETE');
  assert.deepEqual(await changes(), ['b2 logged ']);
  assert.equal((await edit({}, 'Sam')).status, 404);
});

test('a view-only link shows everything and changes nothing', async () => {
  const { data: made } = await request('/api/groups', 'POST', { name: 'The Table' });
  const azul = { game: 'Azul', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'] };
  const { data: play } = await request(`/api/groups/${made.id}/plays`, 'POST', azul);
  const { data: full } = await request(`/api/groups/${made.id}`);
  assert.equal(full.canEdit, true);
  assert.match(full.viewKey, /^[a-f0-9]{48}$/);
  assert.equal(full.viewKey, made.viewKey);
  const view = `/api/groups/${full.viewKey}`;
  const { data: seen } = await request(view);
  const { viewKey, ...rest } = full;
  assert.deepEqual(seen, { ...rest, canEdit: false });
  assert.ok(!JSON.stringify(seen).includes(made.id)); // Nothing in there gives the other link away.
  for (const [path, method, body] of [
    ['/plays', 'POST', azul], [`/plays/${play.id}`, 'PUT', { ...azul, game: 'Catan' }], [`/plays/${play.id}`, 'PATCH', { note: 'Hi' }], [`/plays/${play.id}`, 'DELETE'],
    ['/tags', 'PUT', { game: 'Azul', tags: ['Tiles'] }], ['/piece', 'PUT', { name: 'Sam', color: 1, shape: 5 }],
    ['/rating', 'PUT', { name: 'Sam', game: 'Azul', stars: 5 }], ['/rename-player', 'POST', { from: 'Sam', to: 'Samuel' }], ['/new-link', 'POST', { key: 'c3'.repeat(24) }],
    ['/add-game', 'POST', { game: 'Root' }], ['/edit-game', 'POST', { from: 'Azul', to: 'Azul 2' }], ['/remove-game', 'POST', { game: 'Azul' }], ['/owners', 'PUT', { game: 'Azul', add: ['Sam'] }],
    ['/add-players', 'POST', { names: ['Kim'] }], ['/remove-player', 'POST', { name: 'Sam' }],
  ]) assert.equal((await request(view + path, method, body)).status, 403, `${method} ${path}`);
  assert.deepEqual((await request(`/api/groups/${made.id}`)).data, full);
});

test('a leaked link can be replaced, and only the new one works', async () => {
  const { data: made } = await request('/api/groups', 'POST', { name: 'The Table' });
  const { data: other } = await request('/api/groups', 'POST', { name: 'Someone else' });
  const replace = (from, key) => request(`/api/groups/${from}/new-link`, 'POST', { key });
  const key = randomBytes(24).toString('hex');
  for (const bad of ['', 'abc', 7, undefined]) assert.equal((await replace(made.id, bad)).status, 400);
  for (const taken of [other.id, other.viewKey, made.id]) assert.equal((await replace(made.id, taken)).status, 409);
  const { status, data } = await replace(made.id, key);
  assert.equal(status, 200);
  assert.equal(data.viewKey, made.viewKey);
  assert.equal((await request(`/api/groups/${made.id}`)).status, 404);
  assert.equal((await request(`/api/groups/${made.id}/plays/${'a1'.repeat(12)}`, 'DELETE')).data.noGroup, true); // Not the same as a game that's gone.
  assert.equal((await replace(made.id, randomBytes(24).toString('hex'))).status, 404);
  assert.deepEqual((await request(`/api/groups/${key}`)).data, data);
  assert.equal((await request(`/api/groups/${made.viewKey}`)).data.canEdit, false);
  assert.equal((await request(`/api/groups/${key}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Alex'], winners: [] })).status, 201);
  assert.equal((await replace(key, randomBytes(24).toString('hex'))).status, 200); // As often as needed.

  // Two people at once: one new link works, and the other person hears that theirs doesn't.
  for (let round = 0; round < 10; round++) {
    const { data: group } = await request('/api/groups', 'POST', { name: 'The Table' });
    const keys = Array.from({ length: 4 }, () => randomBytes(24).toString('hex'));
    const replies = await Promise.all(keys.map(next => replace(group.id, next)));
    assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 404, 404, 404]);
    const works = await Promise.all(keys.map(async next => (await request(`/api/groups/${next}`)).status));
    assert.deepEqual(works, replies.map(reply => reply.status));
  }
});

test('ratings follow a corrected game name', async () => {
  const group = await newGroup();
  const details = { date: '2026-02-28', players: ['Alex', 'Sam'], winners: [] };
  const log = async game => (await request(`${group}/plays`, 'POST', { ...details, game })).data.id;
  const correct = (id, game) => request(`${group}/plays/${id}`, 'PUT', { ...details, game });
  const rate = (name, stars, game) => request(`${group}/rating`, 'PUT', { name, game, stars });
  const ratings = async () => (await request(group)).data.ratings.map(({ game, player, stars }) => `${game} ${player} ${stars}`).sort();
  const typo = await log('Azull');
  await rate('Alex', 4, 'Azull');
  assert.equal((await correct(typo, 'Azul')).status, 200);
  assert.deepEqual(await ratings(), ['azul alex 4']);
  await correct(typo, 'AZUL');
  assert.deepEqual(await ratings(), ['azul alex 4']);

  // The right name was already rated: a rating there wins.
  const again = await log('Azull');
  await rate('Alex', 1, 'Azull');
  await rate('Sam', 2, 'Azull');
  await correct(again, 'Azul');
  assert.deepEqual((await ratings()).filter(line => line.startsWith('azul ')), ['azul alex 4', 'azul sam 2']);

  // Another play still has the old name, so its ratings stay.
  await correct(again, 'Chess');
  assert.deepEqual((await ratings()).filter(line => line.startsWith('azul ')), ['azul alex 4', 'azul sam 2']);

  // An old rating for a game nobody has played since gives way.
  await rate('Alex', 1, 'Chess');
  await request(`${group}/plays/${again}`, 'DELETE');
  const chess = await log('Ches');
  await rate('Alex', 5, 'Ches');
  await correct(chess, 'Chess');
  assert.ok((await ratings()).includes('chess alex 5'));
  assert.equal((await correct('00000000-0000-4000-8000-000000000000', 'Go')).status, 404);
});

test('a group can race in seasons, change their length and stop, without touching its games', async () => {
  const { data: created } = await request('/api/groups', 'POST', { name: 'The Table' });
  const group = `/api/groups/${created.id}`;
  assert.equal(created.seasonMonths, 0);
  await request(`${group}/plays`, 'POST', { game: 'Chess', date: '2026-02-28', players: ['Alex', 'Sam'], winner: 'Sam' });
  const { plays } = (await request(group)).data;
  for (const months of [3, 12, 6, 0, 3]) {
    const saved = await request(`${group}/seasons`, 'PUT', { months });
    assert.deepEqual([saved.status, saved.data.seasonMonths, saved.data.plays], [200, months, plays]);
    assert.deepEqual((await request(group)).data, saved.data);
  }
  for (const months of [1, -3, '6', null, undefined]) assert.equal((await request(`${group}/seasons`, 'PUT', { months })).status, 400);
  assert.equal((await request(`${group}/rename`, 'POST', { name: 'Table Two' })).data.seasonMonths, 3);

  // The just-watch link sees them but can't change them.
  const watch = `/api/groups/${created.viewKey}`;
  assert.equal((await request(watch)).data.seasonMonths, 3);
  assert.equal((await request(`${watch}/seasons`, 'PUT', { months: 6 })).status, 403);
  assert.equal((await request(group)).data.seasonMonths, 3);
});

test('a group votes on a game, and nobody sees how it is going before they voted', async () => {
  const group = await newGroup();
  const { viewKey } = (await request(group)).data;
  const [sam, kim] = ['a', 'b'].map(letter => ({ 'X-Phone': letter.repeat(24) }));
  const start = (games, more) => request(`${group}/start-vote`, 'POST', { games, ends: new Date(Date.now() + 7200000).toISOString(), ...more });
  const cast = (vote, name, marks, phone) => request(`${group}/ballot`, 'PUT', { vote, name, marks }, phone);
  const count = vote => request(`${group}/count-votes`, 'POST', { vote });

  assert.equal((await request(group)).data.vote, null);
  for (const games of [undefined, ['Azul'], ['Azul', 'azul'], Array.from({ length: 13 }, (_, index) => `Game ${index}`)]) assert.equal((await start(games)).status, 400);
  const { status, data: { vote } } = await start(['Azul', 'Catan', 'Root']);
  assert.equal(status, 201);
  assert.deepEqual([vote.games, vote.voters, vote.winner, vote.tally], [['Azul', 'Catan', 'Root'], [], null, undefined]);
  assert.equal((await start(['Go', 'Chess'])).status, 409); // One at a time.
  assert.equal((await count(vote.id)).status, 400); // Nobody has voted.

  assert.equal((await cast(vote.id, 'Sam', ['want', 'ok', 'pass'], sam)).status, 200);
  for (const bad of [['want'], ['want', 'ok', 'maybe'], undefined]) assert.notEqual((await cast(vote.id, 'Kim', bad, kim)).status, 200);
  assert.equal((await cast(vote.id, 'Kim', ['ok', 'ok', 'ok'])).status, 400); // It doesn't say which phone.
  assert.equal((await cast('0'.repeat(24), 'Kim', ['ok', 'ok', 'ok'], kim)).status, 409);
  const seenBy = async phone => (await request(`${group}/vote`, 'GET', undefined, phone)).data.vote;
  assert.deepEqual([(await seenBy(kim)).tally, (await seenBy(kim)).voters, (await seenBy(kim)).mine], [undefined, ['Sam'], []]);
  assert.deepEqual((await seenBy(sam)).tally[0], { want: 1, ok: 0, pass: 0 });
  assert.ok(!JSON.stringify(await seenBy(kim)).includes('a'.repeat(24)));

  // Voting again replaces the first one. Azul and Root get as many Wants, and Azul has fewer Passes.
  await cast(vote.id, 'Kim', ['pass', 'want', 'ok'], kim);
  await cast(vote.id, 'kim', ['ok', 'pass', 'want'], kim);
  await request(`${group}/rename-game`, 'POST', { from: 'Azul', to: 'Azul Mini' }); // It isn't on the list, so nothing changes.
  assert.equal((await request(`/api/groups/${viewKey}/ballot`, 'PUT', { vote: vote.id, name: 'Lee', marks: ['ok', 'ok', 'ok'] }, kim)).status, 403);
  assert.equal((await request(`/api/groups/${viewKey}`)).data.vote.tally, undefined);
  const { data: counted } = await count(vote.id);
  assert.deepEqual([counted.vote.winner, counted.vote.rolled, counted.vote.voters], [0, false, ['kim', 'Sam']]);
  assert.deepEqual((await count(vote.id)).data.vote.winner, 0);
  assert.equal((await cast(vote.id, 'Lee', ['ok', 'ok', 'ok'], kim)).status, 409); // Too late.
  assert.deepEqual((await request(`/api/groups/${viewKey}`)).data.vote.tally[2], { want: 1, ok: 0, pass: 1 });

  // The next one starts empty. A tie goes to the die, but only between the best.
  const next = (await start(['Azul', 'Catan', 'Root'])).data.vote;
  assert.deepEqual(next.voters, []);
  await cast(next.id, 'Sam', ['want', 'pass', 'want'], sam);
  const tied = (await count(next.id)).data.vote;
  assert.ok(tied.rolled && [0, 2].includes(tied.winner));

  const last = (await start(['Go', 'Chess'])).data.vote;
  await request(`${group}/end-vote`, 'POST', { vote: next.id }); // An old one, from a page that's behind.
  assert.equal((await seenBy(sam)).id, last.id);
  assert.equal((await request(`${group}/end-vote`, 'POST', { vote: last.id })).data.vote, null);
});

test('a vote follows new names and is gone the next day', async () => {
  const group = await newGroup();
  const phone = { 'X-Phone': 'c'.repeat(24) };
  await request(`${group}/plays`, 'POST', { game: 'Azul', date: '2026-02-28', players: ['Sam'] });
  const { data: { vote } } = await request(`${group}/start-vote`, 'POST', { games: ['Azul', 'Go'] });
  await request(`${group}/ballot`, 'PUT', { vote: vote.id, name: 'Sam', marks: ['want', 'ok'] }, phone);
  await request(`${group}/rename-game`, 'POST', { from: 'azul', to: 'Azul Mini' });
  const { data } = await request(`${group}/rename-player`, 'POST', { from: 'Sam', to: 'Samuel' }, phone);
  assert.deepEqual([data.vote.games, data.vote.voters, data.vote.mine], [['Azul Mini', 'Go'], ['Samuel'], [{ name: 'Samuel', marks: ['want', 'ok'] }]]);

  await stop();
  execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', '--persist-to', dataDir, '--command', `UPDATE votes SET ends = '2026-01-01T00:00:00.000Z' WHERE id = '${vote.id}'`], { ...options, stdio: 'pipe' });
  await start();
  assert.equal((await request(group)).data.vote, null);
  assert.equal((await request(`${group}/ballot`, 'PUT', { vote: vote.id, name: 'Kim', marks: ['ok', 'ok'] }, phone)).status, 409);
  const fresh = await request(`${group}/start-vote`, 'POST', { games: ['Go', 'Chess'] });
  assert.deepEqual([fresh.status, fresh.data.vote.voters], [201, []]);
});

test('photos belong to a game, lose their location, and go when it goes', async () => {
  const group = await newGroup();
  const part = (label, words) => Buffer.concat([Buffer.from([0xff, label, 0, words.length + 2]), Buffer.from(words)]);
  const start = Buffer.from([0xff, 0xd8]);
  const picture = Buffer.concat([part(0xdb, 'table'), Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9])]);
  const jpeg = Buffer.concat([start, part(0xe0, 'JFIF'), part(0xe1, 'Exif GPS 52.37'), part(0xe2, 'ICC_PROFILE P3'), part(0xe2, 'MPF GPS'), part(0xfe, 'at home'), picture]);
  const clean = Buffer.concat([start, part(0xe0, 'JFIF'), part(0xe2, 'ICC_PROFILE P3'), picture]);
  const photo = number => String(number).padStart(24, '0');
  const send = async (url, method = 'PUT', body = jpeg) => {
    const response = await fetch(address + url, { method, ...(method === 'PUT' ? { body } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const play = { game: 'Azul', date: '2027-01-02', players: ['Alex', 'Sam'], winners: ['Alex'] };
  const { data: { id } } = await request(`${group}/plays`, 'POST', play);
  const { data: { id: other } } = await request(`${group}/plays`, 'POST', play);
  const photos = `${group}/plays/${id}/photos`;

  assert.deepEqual(await send(`${photos}/${photo(1)}`), { status: 200, data: { photos: [{ id: photo(1), play: id }] } });
  assert.equal((await send(`${photos}/${photo(1)}`)).data.photos.length, 1); // Again after a lost reply.
  const { data } = await request(group);
  assert.deepEqual(data.photos, [{ id: photo(1), play: id }]);

  // Everyone with a link can see it, and only the play-along link can change it.
  const watch = `/api/groups/${data.viewKey}`;
  for (const link of [group, watch]) {
    const response = await fetch(`${address}${link}/photos/${photo(1)}`);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), clean);
  }
  assert.equal((await send(`${watch}/plays/${id}/photos/${photo(2)}`)).status, 403);
  assert.equal((await send(`${watch}/plays/${id}/photos/${photo(1)}`, 'DELETE')).status, 403);
  assert.equal((await fetch(`${address}${await newGroup()}/photos/${photo(1)}`)).status, 404);

  // Only photos, not too large, and only for a game that's there.
  for (const bad of ['', '<svg onload="alert(1)">', jpeg.subarray(0, 30), Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0, 0, 0])]) assert.equal((await send(`${photos}/${photo(2)}`, 'PUT', bad)).status, 400);
  assert.equal((await send(`${photos}/${photo(2)}`, 'PUT', Buffer.concat([jpeg, Buffer.alloc(900000)]))).status, 413);
  assert.equal((await send(`${group}/plays/${photo(9)}/photos/${photo(2)}`)).status, 404);
  assert.equal((await send(`${photos}/${photo(2)}`, 'PUT', Buffer.concat([jpeg, Buffer.alloc(800000)]))).status, 200);

  for (const number of [3, 4, 5, 6]) assert.equal((await send(`${photos}/${photo(number)}`)).status, 200);
  assert.equal((await send(`${photos}/${photo(7)}`)).status, 409);
  assert.equal((await send(`${photos}/${photo(6)}`)).status, 200); // A retry still counts as saved.
  assert.equal((await send(`${group}/plays/${other}/photos/${photo(8)}`)).status, 200);
  assert.deepEqual((await send(`${photos}/${photo(3)}`, 'DELETE')).data.photos.map(entry => entry.id), [1, 2, 4, 5, 6].map(photo));
  assert.equal((await send(`${photos}/${photo(3)}`, 'DELETE')).status, 200);

  // Changing only the photos is still a change.
  assert.deepEqual((await request(`${group}/plays/${id}`, 'PUT', { ...play, by: 'Sam' })).changes.map(change => change.kind), ['logged']);
  assert.deepEqual((await request(`${group}/plays/${id}`, 'PUT', { ...play, by: 'Sam', photosChanged: true })).changes.map(change => change.kind), ['logged', 'changed']);

  await request(`${group}/plays/${id}`, 'DELETE');
  assert.deepEqual((await request(group)).data.photos, [{ id: photo(8), play: other }]);
  assert.equal((await fetch(`${address}${group}/photos/${photo(1)}`)).status, 404);
});

test('every file the page asks for is served', async () => {
  const publicDir = path.join(root, 'public');
  const page = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const styles = fs.readFileSync(path.join(publicDir, 'styles.css'), 'utf8');
  const files = [
    ...[...page.matchAll(/(?:src|href)="([\w./-]+\.\w+)"/g)].map(match => match[1]),
    ...[...styles.matchAll(/url\(["']([^"']+)["']\)/g)].map(match => match[1]),
  ];
  assert.ok(files.length >= 6);
  for (const file of new Set(files)) {
    const response = await fetch(`${address}/${file}`);
    assert.equal(response.status, 200, file);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(path.join(publicDir, file)), file);
  }
  const home = await fetch(address);
  assert.equal(await home.text(), page);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
});
