// The API, run as a Cloudflare Worker. Cloudflare serves the files in public/ itself,
// with the headers in public/_headers, so only other addresses reach this code.

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function send(status, data) {
  return new Response(JSON.stringify(data), { status, headers });
}

function randomId(bytes) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readBody(request) {
  const body = await request.text();
  if (body.length > 16384) throw Object.assign(new Error('Request is too large.'), { status: 413 });
  try {
    return JSON.parse(body);
  } catch {
    throw Object.assign(new Error('Invalid request.'), { status: 400 });
  }
}

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

// Checks a game from the page. Throws a 400 with the reason if something is off.
function readPlay(body) {
  const check = (ok, message) => { if (!ok) throw Object.assign(new Error(message), { status: 400 }); };
  const names = value => (Array.isArray(value) ? value.map(name => text(name, 40)).filter(Boolean) : []);
  const unique = list => new Set(list.map(name => name.toLowerCase())).size === list.length;
  const game = text(body?.game, 80);
  const date = text(body?.date, 10);
  const players = names(body?.players);
  // '' when players compete. 'won' or 'lost' when everyone plays together against the game.
  const team = body?.team ?? '';
  // A page that was opened before ties existed still sends one `winner`.
  let winners = names(body?.winners ?? [body?.winner]);
  // One score per player, in the same order. null means that player has none.
  let scores = body?.scores ?? [];

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  check(game && validDate && players.length >= 1 && players.length <= 20 && unique(players), 'Enter a game, a valid date, and 1–20 different players.');
  check(['', 'won', 'lost'].includes(team), 'Invalid request.');
  if (team) winners = team === 'won' ? players : [];
  check(unique(winners) && winners.every(name => players.includes(name)), 'Every winner must be one of the players.');
  check(Array.isArray(scores) && (!scores.length || scores.length === players.length) && scores.every(score => score === null || (Number.isFinite(score) && Math.abs(score) <= 1e9)), 'Scores must be numbers, one for each player.');
  if (scores.every(score => score === null)) scores = [];
  return { game, date, players, winners, team, scores };
}

// Games logged before ties, team games and scores had one `winner`, or '' for nobody.
function upgradePlay({ winner, ...play }) {
  return play.winners ? play : { ...play, winners: winner ? [winner] : [], team: '', scores: [] };
}

// Every game is one row, so two people logging at once can't overwrite each other.
async function readPlays(db, groupId) {
  const { results } = await db.prepare('SELECT id, details FROM plays WHERE group_id = ? ORDER BY position').bind(groupId).all();
  return results.map(row => upgradePlay({ id: row.id, ...JSON.parse(row.details) }));
}

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const playedIn = (play, name) => play.players.some(player => sameName(player, name));

// Gives a player a new name in every game. If that name is someone else's, the two become one person.
async function renamePlayer(db, groupId, plays, from, to) {
  const swap = names => names.map(name => (sameName(name, from) ? to : name));
  const changes = plays.filter(play => playedIn(play, from)).map(({ id, ...details }) => (
    { id, details: { ...details, players: swap(details.players), winners: swap(details.winners) } }
  ));
  // One statement, so every game changes or none does, however many there are.
  await db.prepare(`UPDATE plays SET details = json_extract(change.value, '$.details')
    FROM json_each(?) AS change WHERE plays.group_id = ? AND plays.id = json_extract(change.value, '$.id')`)
    .bind(JSON.stringify(changes), groupId).run();
}

async function handle(request, db) {
  const { method } = request;
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (method !== 'GET' && origin && origin !== url.origin) return send(403, { error: 'Request origin not allowed.' });

  if (method === 'POST' && url.pathname === '/api/groups') {
    const body = await readBody(request);
    const name = text(body?.name, 60);
    if (!name) return send(400, { error: 'Enter a group name.' });
    const id = randomId(24);
    await db.prepare('INSERT INTO groups (id, name) VALUES (?, ?)').bind(id, name).run();
    return send(201, { id, name, plays: [] });
  }

  const match = url.pathname.match(/^\/api\/groups\/([a-f0-9]{48})(?:\/rename-player|\/plays(?:\/([a-f0-9]{24}))?)?$/);
  const group = match && await db.prepare('SELECT name FROM groups WHERE id = ?').bind(match[1]).first();
  if (!group) return send(404, { error: 'Group not found.' });
  const id = match[1];

  if (method === 'GET' && url.pathname.endsWith(id)) {
    return send(200, { name: group.name, plays: await readPlays(db, id) });
  }
  if (method === 'POST' && url.pathname.endsWith('/plays')) {
    const body = await readBody(request);
    const playId = body?.id ?? randomId(12);
    if (typeof playId !== 'string' || !/^[a-f0-9]{24}$/.test(playId)) return send(400, { error: 'Invalid request.' });
    const details = readPlay(body);
    // The page picks the id, so a retry after a lost reply updates the game instead of adding it again.
    await db.prepare('INSERT INTO plays (group_id, id, details) VALUES (?, ?, ?) ON CONFLICT (group_id, id) DO UPDATE SET details = excluded.details')
      .bind(id, playId, JSON.stringify(details)).run();
    return send(201, { id: playId, ...details });
  }
  if (method === 'PUT' && match[2]) {
    const details = readPlay(await readBody(request));
    const { meta } = await db.prepare('UPDATE plays SET details = ? WHERE group_id = ? AND id = ?').bind(JSON.stringify(details), id, match[2]).run();
    return meta.changes ? send(200, { id: match[2], ...details }) : send(404, { error: 'Play not found.' });
  }
  if (method === 'POST' && url.pathname.endsWith('/rename-player')) {
    const body = await readBody(request);
    const from = text(body?.from, 40);
    const to = text(body?.to, 40);
    if (!from || !to) return send(400, { error: 'Enter a name.' });
    const plays = await readPlays(db, id);
    if (!plays.some(play => playedIn(play, from))) return send(404, { error: 'That player isn’t in this group any more.' });
    if (!sameName(from, to) && plays.some(play => playedIn(play, to))) {
      if (body.merge !== true) return send(409, { error: `${to} is already in this group.` });
      const both = plays.find(play => playedIn(play, from) && playedIn(play, to));
      if (both) return send(409, { error: `${from} and ${to} played ${both.game} together, so they can’t be the same person.` });
    }
    await renamePlayer(db, id, plays, from, to);
    return send(200, { name: group.name, plays: await readPlays(db, id) });
  }
  if (method === 'DELETE' && match[2]) {
    const { meta } = await db.prepare('DELETE FROM plays WHERE group_id = ? AND id = ?').bind(id, match[2]).run();
    return meta.changes ? send(200, { ok: true }) : send(404, { error: 'Play not found.' });
  }
  return send(404, { error: 'Not found.' });
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env.DB);
    } catch (error) {
      if (error.status) return send(error.status, { error: error.message });
      console.error(error);
      return send(500, { error: 'Something went wrong. Please try again.' });
    }
  },
};
