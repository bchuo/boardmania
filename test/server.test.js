const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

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
  return { status: response.status, data: await response.json() };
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
  const saved = { ...rest, winners: ['Sam'], team: '', scores: [] };
  assert.deepEqual((await request(`${group}/plays`, 'POST', chess)).data, saved);
  const { data: azul } = await request(`${group}/plays`, 'POST', { ...chess, id: undefined, game: 'Azul' });
  assert.equal((await request(`${group}/plays`, 'POST', { ...chess, winner: 'Alex' })).status, 201);
  assert.deepEqual((await request(group)).data.plays, [{ ...saved, winners: ['Alex'] }, azul]);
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
  const lost = (await log({ team: 'lost', winners: ['Sam'] })).data;
  assert.deepEqual([lost.winners, lost.team], [[], 'lost']);
  const nobody = (await log({ winners: [], scores: [null, null, null] })).data;
  assert.deepEqual([nobody.winners, nobody.team, nobody.scores], [[], '', []]);
  assert.deepEqual((await log({ winners: ['Kim'], scores: [null, 0, 12] })).data.scores, [null, 0, 12]);

  for (const bad of [
    { winners: ['Lee'] }, { winners: ['Sam', 'Sam'] }, { team: 'drew' }, { team: 1 },
    { scores: [1, 2] }, { scores: ['1', 2, 3] }, { scores: [1e10, 2, 3] }, { scores: 'high' },
  ]) assert.equal((await log(bad)).status, 400, JSON.stringify(bad));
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
  const chess = { game: 'Chess', date: '2026-02-28', players: ['Alex', 'Sam'], winners: ['Sam'], team: '', scores: [] };
  const { data: first } = await request(plays, 'POST', chess);
  const { data: second } = await request(plays, 'POST', chess);

  const fixed = { game: 'Azul', date: '2026-02-27', players: ['Alex', 'Kim'], winners: ['Alex', 'Kim'], team: '', scores: [30, 30] };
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
    { id: 'a1'.repeat(12), ...old, winners: ['Sam'], team: '', scores: [] },
    { id: 'b2'.repeat(12), ...old, winners: [], team: '', scores: [] },
  ]);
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
