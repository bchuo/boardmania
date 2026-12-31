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

const PHOTOS_PER_PLAY = 6;
const PHOTO_BYTES = 900_000;
// The free plan's database holds 500 MB. Photos stop well before that, so there's always room to log games.
const PHOTO_ROOM = 400_000_000;

// Reads a photo and takes out the notes a camera leaves in it, like where it was taken. The page already
// draws a fresh copy without them, so this is for anything that slips through.
async function readPhoto(request) {
  const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (Number(request.headers.get('Content-Length')) > PHOTO_BYTES) refuse(413, 'That photo is too large.');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > PHOTO_BYTES) refuse(413, 'That photo is too large.');
  const broken = () => refuse(400, 'That isn’t a photo we can use.');
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) broken();
  const kept = [bytes.subarray(0, 2)];
  let at = 2;
  // A JPEG is a row of labelled parts, and the picture itself starts at the one labelled DA.
  while (bytes[at + 1] !== 0xda) {
    const size = 2 + bytes[at + 2] * 256 + bytes[at + 3];
    if (bytes[at] !== 0xff || !(size >= 4) || at + size >= bytes.length) broken();
    const label = bytes[at + 1];
    // Of the notes, only the ones about how to show the colors stay.
    const colors = label === 0xe0 || label === 0xee || (label === 0xe2 && String.fromCharCode(...bytes.subarray(at + 4, at + 15)) === 'ICC_PROFILE');
    const note = (label >= 0xe0 && label <= 0xef) || label === 0xfe;
    if (!note || colors) kept.push(bytes.subarray(at, at + size));
    at += size;
  }
  if (bytes[at] !== 0xff) broken();
  kept.push(bytes.subarray(at));
  return new Uint8Array(await new Blob(kept).arrayBuffer());
}

// Checks a game from the page. Throws a 400 with the reason if something is off.
function readPlay(body) {
  const check = (ok, message) => { if (!ok) throw Object.assign(new Error(message), { status: 400 }); };
  const names = value => (Array.isArray(value) ? value.map(name => text(name, 40)).filter(Boolean) : []);
  const unique = list => new Set(list.map(name => name.toLowerCase())).size === list.length;
  const game = text(body?.game, 80);
  const date = text(body?.date, 10);
  const players = names(body?.players);
  // '' when players compete. 'won' or 'lost' when everyone plays together against the game. 'side' when the winners were
  // a team that beat the others.
  let team = body?.team ?? '';
  // A page that was opened before ties existed still sends one `winner`.
  let winners = names(body?.winners ?? [body?.winner]);
  // One score per player, in the same order. null means that player has none.
  let scores = body?.scores ?? [];
  const note = text(body?.note, 500);

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  check(game && validDate && players.length >= 1 && players.length <= 20 && unique(players), 'Enter a game, a valid date, and 1–20 different players.');
  check(['', 'won', 'lost', 'side'].includes(team), 'Invalid request.');
  if (team === 'won' || team === 'lost') winners = team === 'won' ? players : [];
  check(unique(winners) && winners.every(name => players.includes(name)), 'Every winner must be one of the players.');
  check(team !== 'side' || winners.length > 1, 'Tap everyone on the winning team.');
  if (team === 'side' && winners.length === players.length) team = 'won'; // Nobody was left to beat.
  check(Array.isArray(scores) && (!scores.length || scores.length === players.length) && scores.every(score => score === null || (Number.isFinite(score) && Math.abs(score) <= 1e9)), 'Scores must be numbers, one for each player.');
  if (scores.every(score => score === null)) scores = [];
  return { game, date, players, winners, team, scores, note };
}

// Fills in what older games were saved without. The first ones had one `winner`, or '' for nobody.
function upgradePlay({ winner, ...play }) {
  return { winners: winner ? [winner] : [], team: '', scores: [], places: [], note: '', ...play };
}

// Counts places the usual way: after two people in 1st, the next one is 3rd.
const rankPlaces = places => places.map(place => 1 + places.filter(other => other < place).length);

// Works out the finishing order from the scores, if the winners have the best ones. Best can be highest or lowest.
// Someone with the same score as the winner lost a tiebreaker, so they come right after.
function placesFromScores({ players, winners, scores }) {
  if (!winners.length || !scores.length || scores.includes(null)) return [];
  for (const points of [scores.map(score => -score), scores]) {
    const best = Math.min(...points);
    if (players.every((name, index) => !winners.includes(name) || points[index] === best)) {
      return rankPlaces(points.map((value, index) => (winners.includes(players[index]) ? -Infinity : value)));
    }
  }
  return [];
}

// Where each player finished, in the same order, or [] if nobody can tell. Places aren't saved with a game any more.
// Older games may have some that were picked by hand, which count if the scores don't say.
function placesOf(play) {
  const { players, winners, team } = play;
  if (team || !winners.length || players.length < 2) return [];
  const found = placesFromScores(play);
  if (found.length) return found;
  if (players.length - winners.length < 2) return rankPlaces(players.map(name => (winners.includes(name) ? 1 : 2)));
  return play.places;
}

const withPlaces = play => ({ ...play, places: placesOf(play) });

// The places picked by hand that still fit after a game was changed, or []. Once the scores have said who came where,
// the ones from before are out of date.
function keptPlaces(before, after) {
  const at = name => before.players.findIndex(player => sameName(player, name));
  const sameScores = after.players.every((name, index) => (before.scores[at(name)] ?? null) === (after.scores[index] ?? null));
  if (!sameScores && placesFromScores(before).length) return [];
  const places = after.players.map(name => before.places[at(name)] ?? null);
  const fit = !after.team && places.every((place, index) => place !== null && (place === 1) === after.winners.includes(after.players[index]));
  return fit ? rankPlaces(places) : [];
}

// The types a game was tagged with. Keeps the first spelling of each.
function readTags(value) {
  if (!Array.isArray(value)) throw Object.assign(new Error('Invalid request.'), { status: 400 });
  const tags = new Map();
  for (const tag of value.map(entry => text(entry, 24)).filter(Boolean)) if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  if (tags.size > 8) throw Object.assign(new Error('A game can have up to 8 tags.'), { status: 400 });
  return [...tags.values()];
}

// Tags belong to the game, so they cover every time it was played.
// Those picked while logging only fill a gap: a friend may have tagged the game since that page loaded.
const saveTags = (db, groupId, game, tags, { onlyIfNone = false } = {}) => db.prepare(`INSERT INTO games (group_id, name_key, tags) VALUES (?, ?, ?)
  ON CONFLICT (group_id, name_key) DO UPDATE SET tags = excluded.tags${onlyIfNone ? " WHERE games.tags = '[]'" : ''}`)
  .bind(groupId, game.toLowerCase(), JSON.stringify(tags));

// Whether the lowest score wins, as in golf. It belongs to the game too.
const saveScoring = (db, groupId, game, lowestWins) => db.prepare(`INSERT INTO games (group_id, name_key, tags, lowest_wins) VALUES (?, ?, '[]', ?)
  ON CONFLICT (group_id, name_key) DO UPDATE SET lowest_wins = excluded.lowest_wins`).bind(groupId, game.toLowerCase(), lowestWins ? 1 : 0);

// The page only sends this when someone changed it.
function readScoring(value) {
  if (typeof value !== 'boolean') throw Object.assign(new Error('Invalid request.'), { status: 400 });
  return value;
}

// Puts a game on the list. One that's there already stays as it is.
const listGame = (db, groupId, game) => db.prepare(`INSERT INTO games (group_id, name_key, tags, name) VALUES (?, ?, '[]', ?)
  ON CONFLICT (group_id, name_key) DO UPDATE SET name = COALESCE(games.name, excluded.name)`).bind(groupId, game.toLowerCase(), game);
const unlistGame = (db, groupId, game) => db.prepare('UPDATE games SET name = NULL WHERE group_id = ? AND name_key = ?').bind(groupId, game.toLowerCase());

const isListed = (db, groupId, game) => db.prepare('SELECT 1 FROM games WHERE group_id = ? AND name_key = ? AND name IS NOT NULL').bind(groupId, game.toLowerCase()).first();

// Who to add to a game's owners, and who to take off. Only what changed is sent, so two friends can do this at once.
function readOwners(body) {
  const [add, remove] = [body?.add ?? [], body?.remove ?? []].map(names => Array.isArray(names) && names.map(name => text(name, 40)).filter(Boolean));
  if (!add || !remove || add.length > 20 || remove.length > 20) throw Object.assign(new Error('Invalid request.'), { status: 400 });
  return { add, remove };
}

const saveOwners = (db, groupId, game, { add, remove }) => [
  // A game that someone owns stays on the list, even if its plays are removed.
  ...(add.length ? [listGame(db, groupId, game)] : []),
  ...remove.map(name => db.prepare('DELETE FROM owners WHERE group_id = ? AND game = ? AND player = ?').bind(groupId, game.toLowerCase(), name.toLowerCase())),
  ...add.map(name => db.prepare('INSERT INTO owners (group_id, game, player, name) VALUES (?, ?, ?, ?) ON CONFLICT (group_id, game, player) DO NOTHING').bind(groupId, game.toLowerCase(), name.toLowerCase(), name)),
];

// Every game is one row, so two people logging at once can't overwrite each other.
async function readPlays(db, groupId) {
  const { results } = await db.prepare('SELECT id, details FROM plays WHERE group_id = ? ORDER BY position').bind(groupId).all();
  return results.map(row => upgradePlay({ id: row.id, ...JSON.parse(row.details) }));
}

const NO_GROUP = { error: 'We can’t find that group. Its link may have been replaced, so ask a friend for the new one.', noGroup: true };

// Finds a group by the key in its link, which either can edit or can only look.
async function findGroup(db, key) {
  const group = await db.prepare(`SELECT id, name, view_key AS viewKey, season_months AS seasonMonths, COALESCE(edit_key, id) = ?1 AS canEdit
    FROM groups WHERE edit_key = ?1 OR view_key = ?1 OR (id = ?1 AND edit_key IS NULL)`).bind(key).first();
  if (!group) return null;
  if (!group.viewKey) {
    await db.prepare('UPDATE groups SET view_key = ? WHERE id = ? AND view_key IS NULL').bind(randomId(24), group.id).run();
    return findGroup(db, key);
  }
  return { ...group, canEdit: Boolean(group.canEdit) };
}

// ---------- The vote on tonight's game ----------

const MOST_TO_VOTE_ON = 12;
const MARKS = ['want', 'ok', 'pass'];

// How often each game got each mark, in the order of the vote.
const tallyOf = (games, ballots) => games.map((_, index) => Object.fromEntries(MARKS.map(mark => [mark, ballots.filter(({ marks }) => marks[index] === mark).length])));

async function readBallots(db, groupId, voteId) {
  const { results } = await db.prepare('SELECT name, phone, marks FROM ballots WHERE group_id = ? AND vote_id = ? ORDER BY player').bind(groupId, voteId).all();
  return results.map(ballot => ({ ...ballot, marks: JSON.parse(ballot.marks) }));
}

// The vote that's on or was counted this evening, or null. How it's going stays a secret until the votes are counted,
// except to a phone that has voted.
async function readVote(db, groupId, phone) {
  const vote = await db.prepare('SELECT id, games, at, winner, rolled FROM votes WHERE group_id = ? AND ends > ?').bind(groupId, new Date().toISOString()).first();
  if (!vote) return null;
  const games = JSON.parse(vote.games);
  const ballots = await readBallots(db, groupId, vote.id);
  const mine = phone ? ballots.filter(ballot => ballot.phone === phone) : [];
  return {
    ...vote,
    games,
    rolled: Boolean(vote.rolled),
    voters: ballots.map(({ name }) => name),
    mine: mine.map(({ name, marks }) => ({ name, marks })),
    ...(mine.length || vote.winner !== null ? { tally: tallyOf(games, ballots) } : {}),
  };
}

// Most Wants wins, fewer Passes breaks a tie, and the die settles what's left.
function countVotes(tally) {
  const best = Math.max(...tally.map(({ want }) => want));
  const wanted = tally.map((marks, index) => ({ ...marks, index })).filter(({ want }) => want === best);
  const fewest = Math.min(...wanted.map(({ pass }) => pass));
  const left = wanted.filter(({ pass }) => pass === fewest);
  return { winner: left[crypto.getRandomValues(new Uint32Array(1))[0] % left.length].index, rolled: left.length > 1 };
}

// Everything the page needs to draw a group. Someone who can only look never gets the key that can edit, or the id,
// because that may be the same thing.
async function readGroup(db, { id, name, canEdit, viewKey, phone, seasonMonths }) {
  const plays = await readPlays(db, id);
  const [games, pieces, ratings, changes, owners, players, photos] = await db.batch([
    db.prepare('SELECT name_key, tags, name, lowest_wins FROM games WHERE group_id = ? ORDER BY name_key').bind(id),
    db.prepare('SELECT player AS name, color, shape FROM pieces WHERE group_id = ? ORDER BY player').bind(id),
    db.prepare('SELECT game, player, stars FROM ratings WHERE group_id = ? ORDER BY game, player').bind(id),
    db.prepare('SELECT play_id AS play, kind, name, at FROM changes WHERE group_id = ? ORDER BY position').bind(id),
    db.prepare('SELECT game, name FROM owners WHERE group_id = ? ORDER BY game, player').bind(id),
    db.prepare('SELECT name FROM players WHERE group_id = ? ORDER BY position').bind(id),
    db.prepare('SELECT id, play_id AS play FROM photos WHERE group_id = ? ORDER BY position').bind(id),
  ]);
  return {
    name,
    canEdit,
    ...(canEdit ? { viewKey } : {}),
    seasonMonths,
    plays: plays.map(withPlaces),
    // `listed` is how a game that someone added to the list is written. The others are only here for their tags and scoring.
    games: games.results.map(row => ({ name: row.name_key, tags: JSON.parse(row.tags), ...(row.name ? { listed: row.name } : {}), ...(row.lowest_wins ? { lowestWins: true } : {}) })),
    pieces: pieces.results,
    ratings: ratings.results,
    changes: changes.results,
    owners: owners.results,
    // Only the ones someone added. The others are in the plays, or own a game.
    players: players.results,
    // Only which game each one belongs to. The page asks for the pictures one by one.
    photos: photos.results,
    vote: await readVote(db, id, phone),
  };
}

// Notes who logged or changed a game, and when. There are no accounts, so it's the name they gave.
function noteChange(db, groupId, playId, kind, body) {
  const name = text(body?.by, 40);
  // A game that's sent again after a lost reply is still logged once, by whoever they say they are now.
  return db.prepare(`INSERT INTO changes (group_id, play_id, kind, player, name, at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (group_id, play_id) WHERE kind = 'logged' DO UPDATE SET player = excluded.player, name = excluded.name`)
    .bind(groupId, playId, kind, name.toLowerCase(), name, new Date().toISOString());
}

const changesOf = (db, groupId, playId) => db.prepare('SELECT play_id AS play, kind, name, at FROM changes WHERE group_id = ? AND play_id = ? ORDER BY position').bind(groupId, playId);

const photosOf = (db, groupId, playId) => db.prepare('SELECT id, play_id AS play FROM photos WHERE group_id = ? AND play_id = ? ORDER BY position').bind(groupId, playId);

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const playedIn = (play, name) => play.players.some(player => sameName(player, name));

// Whether someone is in the group: they played, were added to the players, or own a game.
const isPlayer = async (db, groupId, plays, name) => plays.some(play => playedIn(play, name)) || Boolean(await db.prepare(`SELECT 1 FROM players WHERE group_id = ?1 AND player = ?2
  UNION ALL SELECT 1 FROM owners WHERE group_id = ?1 AND player = ?2`).bind(groupId, name.toLowerCase()).first());

// Gives a player a new name in every game. If that name is someone else's, the two become one person.
async function renamePlayer(db, groupId, plays, from, to, taken) {
  const swap = names => names.map(name => (sameName(name, from) ? to : name));
  const changes = plays.filter(play => playedIn(play, from)).map(({ id, ...details }) => (
    { id, details: { ...details, players: swap(details.players), winners: swap(details.winners) } }
  ));
  // One statement, so every game changes or none does, however many there are.
  const games = db.prepare(`UPDATE plays SET details = json_extract(change.value, '$.details')
    FROM json_each(?) AS change WHERE plays.group_id = ? AND plays.id = json_extract(change.value, '$.id')`)
    .bind(JSON.stringify(changes), groupId);
  const changed = db.prepare('UPDATE changes SET player = ?, name = ? WHERE group_id = ? AND player = ?').bind(to.toLowerCase(), to, groupId, from.toLowerCase());
  // What they own, their place among the players and their vote move along too. If both had the same, one is enough.
  const owned = ['owners', 'players', 'ballots'].flatMap(table => [
    db.prepare(`UPDATE OR IGNORE ${table} SET player = ?, name = ? WHERE group_id = ? AND player = ?`).bind(to.toLowerCase(), to, groupId, from.toLowerCase()),
    ...(sameName(from, to) ? [] : [db.prepare(`DELETE FROM ${table} WHERE group_id = ? AND player = ?`).bind(groupId, from.toLowerCase())]),
  ]);
  if (sameName(from, to)) return db.batch([games, changed, ...owned]);
  // Their piece and ratings move along, unless the person they become already has their own.
  const names = [from.toLowerCase(), to.toLowerCase()];
  // If nobody has that name now, what an earlier player left under it gives way.
  const clash = taken ? 'IGNORE' : 'REPLACE';
  await db.batch([games, changed, ...owned, ...['pieces', 'ratings'].flatMap(table => [
    db.prepare(`UPDATE OR ${clash} ${table} SET player = ? WHERE group_id = ? AND player = ?`).bind(names[1], groupId, names[0]),
    db.prepare(`DELETE FROM ${table} WHERE group_id = ? AND player = ?`).bind(groupId, names[0]),
  ])]);
}

// Gives a game a new name everywhere: every time it was played, its place on the list, types, ratings and owners.
// The new name must be free. What an earlier game left under it gives way.
async function renameGame(db, groupId, plays, from, to) {
  const vote = await db.prepare('SELECT id, games FROM votes WHERE group_id = ?').bind(groupId).first();
  const keys = [to.toLowerCase(), groupId, from.toLowerCase()];
  // However it was written each time. Only the name is touched, so a friend can change something else at the same moment.
  const spellings = [...new Set(plays.map(play => play.game).filter(game => sameName(game, from)))];
  return [
    db.prepare(`UPDATE plays SET details = json_set(details, '$.game', ?)
      WHERE group_id = ? AND json_extract(details, '$.game') IN (SELECT value FROM json_each(?))`).bind(to, groupId, JSON.stringify(spellings)),
    // Types that were picked for the new name earlier fill a gap.
    db.prepare(`UPDATE games SET tags = COALESCE((SELECT old.tags FROM games AS old WHERE old.group_id = games.group_id AND old.name_key = ?), tags)
      WHERE group_id = ? AND name_key = ? AND tags = '[]'`).bind(...keys),
    db.prepare('UPDATE OR REPLACE games SET name_key = ?1, name = CASE WHEN name IS NULL THEN NULL ELSE ?4 END WHERE group_id = ?2 AND name_key = ?3').bind(...keys, to),
    ...['ratings', 'owners'].map(table => db.prepare(`UPDATE OR REPLACE ${table} SET game = ? WHERE group_id = ? AND game = ?`).bind(...keys)),
    ...(vote ? [db.prepare('UPDATE votes SET games = ? WHERE group_id = ? AND id = ?').bind(JSON.stringify(JSON.parse(vote.games).map(game => (sameName(game, from) ? to : game))), groupId, vote.id)] : []),
  ];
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
    return send(201, { id, ...await readGroup(db, await findGroup(db, id)) });
  }

  const match = url.pathname.match(/^\/api\/groups\/([a-f0-9]{48})(?:\/rename|\/seasons|\/rename-player|\/tags|\/piece|\/rating|\/new-link|\/add-game|\/remove-game|\/rename-game|\/edit-game|\/add-players|\/remove-player|\/owners|\/vote|\/start-vote|\/ballot|\/count-votes|\/end-vote|\/photos\/([a-f0-9]{24})|\/plays(?:\/([a-f0-9]{24})(?:\/photos\/([a-f0-9]{24}))?)?)?$/);
  const found = match && await findGroup(db, match[1]);
  if (!found) return send(404, NO_GROUP);
  // A phone that voted says so with every request, so it can see how the vote is going.
  const group = { ...found, phone: request.headers.get('X-Phone') };
  if (method !== 'GET' && !group.canEdit) return send(403, { error: 'This link can only look, not change anything.' });
  const { id } = group;
  const [, , pictureId, playInUrl, photoId] = match;

  if (method === 'GET' && url.pathname.endsWith(match[1])) {
    return send(200, await readGroup(db, group));
  }
  // Only the vote, because phones ask for it every few seconds while it's on.
  if (method === 'GET' && url.pathname.endsWith('/vote')) {
    return send(200, { vote: await readVote(db, id, group.phone) });
  }
  if (method === 'POST' && url.pathname.endsWith('/start-vote')) {
    const body = await readBody(request);
    const games = Array.isArray(body?.games) ? body.games.map(game => text(game, 80)).filter(Boolean) : [];
    if (games.length < 2 || new Set(games.map(game => game.toLowerCase())).size < games.length) return send(400, { error: 'Pick at least two games to vote on.' });
    if (games.length > MOST_TO_VOTE_ON) return send(400, { error: `That’s a lot to vote on. Keep it to ${MOST_TO_VOTE_ON} games.` });
    // Only the page knows when it's morning there. Whatever it says, a vote lasts an hour at least and a day or so at most.
    const now = Date.now();
    const HOUR = 3600000;
    const ends = Math.min(Math.max(Date.parse(body.ends) || now + 12 * HOUR, now + HOUR), now + 26 * HOUR);
    const [{ meta }] = await db.batch([
      // A vote that was counted, or is from another day, makes room for a new one.
      db.prepare(`INSERT INTO votes (group_id, id, games, at, ends) VALUES (?1, ?2, ?3, ?4, ?5)
        ON CONFLICT (group_id) DO UPDATE SET id = excluded.id, games = excluded.games, at = excluded.at, ends = excluded.ends, winner = NULL, rolled = 0
        WHERE votes.winner IS NOT NULL OR votes.ends <= ?4`).bind(id, randomId(12), JSON.stringify(games), new Date(now).toISOString(), new Date(ends).toISOString()),
      db.prepare('DELETE FROM ballots WHERE group_id = ?1 AND vote_id <> (SELECT id FROM votes WHERE group_id = ?1)').bind(id),
    ]);
    if (!meta.changes) return send(409, { error: 'There’s already a vote on. Finish that one first.' });
    return send(201, await readGroup(db, group));
  }
  // Voting again under the same name replaces their vote.
  if (method === 'PUT' && url.pathname.endsWith('/ballot')) {
    const body = await readBody(request);
    const name = text(body?.name, 40);
    const marks = body?.marks;
    if (!name || !/^[a-f0-9]{24}$/.test(group.phone ?? '') || !Array.isArray(marks) || !marks.every(mark => MARKS.includes(mark))) return send(400, { error: 'Invalid request.' });
    const { meta } = await db.prepare(`INSERT INTO ballots (group_id, player, name, vote_id, phone, marks)
      SELECT ?1, ?2, ?3, id, ?4, ?5 FROM votes WHERE group_id = ?1 AND id = ?6 AND winner IS NULL AND ends > ?7 AND json_array_length(games) = json_array_length(?5)
      ON CONFLICT (group_id, player) DO UPDATE SET name = excluded.name, vote_id = excluded.vote_id, phone = excluded.phone, marks = excluded.marks`)
      .bind(id, name.toLowerCase(), name, group.phone, JSON.stringify(marks), String(body.vote), new Date().toISOString()).run();
    if (!meta.changes) return send(409, { error: 'That vote is over.' });
    return send(200, await readGroup(db, group));
  }
  // Counting again after a lost reply, or just after a friend, changes nothing.
  if (method === 'POST' && url.pathname.endsWith('/count-votes')) {
    const voteId = String((await readBody(request))?.vote);
    const vote = await db.prepare('SELECT games FROM votes WHERE group_id = ? AND id = ? AND winner IS NULL AND ends > ?').bind(id, voteId, new Date().toISOString()).first();
    if (vote) {
      const ballots = await readBallots(db, id, voteId);
      if (!ballots.length) return send(400, { error: 'Nobody has voted yet.' });
      const { winner, rolled } = countVotes(tallyOf(JSON.parse(vote.games), ballots));
      await db.prepare('UPDATE votes SET winner = ?, rolled = ? WHERE group_id = ? AND id = ? AND winner IS NULL').bind(winner, Number(rolled), id, voteId).run();
    }
    return send(200, await readGroup(db, group));
  }
  if (method === 'POST' && url.pathname.endsWith('/end-vote')) {
    const voteId = String((await readBody(request))?.vote);
    await db.batch(['DELETE FROM ballots WHERE group_id = ? AND vote_id = ?', 'DELETE FROM votes WHERE group_id = ? AND id = ?'].map(sql => db.prepare(sql).bind(id, voteId)));
    return send(200, await readGroup(db, group));
  }
  if (method === 'GET' && pictureId) {
    // As text, because D1 hands over raw bytes as a long list of numbers, which is slow to read.
    const photo = await db.prepare('SELECT hex(jpeg) AS jpeg FROM photos WHERE group_id = ? AND id = ?').bind(id, pictureId).first();
    if (!photo) return send(404, { error: 'That photo was removed.' });
    // A photo never changes, so a phone only has to fetch it once.
    return new Response(Uint8Array.fromHex(photo.jpeg), { headers: { ...headers, 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' } });
  }
  if (method === 'PUT' && photoId) {
    const jpeg = await readPhoto(request);
    const { results, meta } = await db.prepare('SELECT 1 FROM plays WHERE group_id = ? AND id = ?').bind(id, playInUrl).run();
    if (!results.length) return send(404, { error: 'Play not found.' });
    if (meta.size_after > PHOTO_ROOM) return send(507, { error: 'There’s no room for more photos. Remove some old ones first.' });
    // One statement, so two friends adding photos at once can't go over the limit, or add one to a game that was just removed.
    // The page picks the id, so a retry after a lost reply doesn't add it twice.
    const [, saved] = await db.batch([
      db.prepare(`INSERT INTO photos (group_id, play_id, id, jpeg) SELECT ?1, ?2, ?3, unhex(?4)
        WHERE EXISTS (SELECT 1 FROM plays WHERE group_id = ?1 AND id = ?2) AND (SELECT COUNT(*) FROM photos WHERE group_id = ?1 AND play_id = ?2) < ?5
        ON CONFLICT (group_id, id) DO NOTHING`).bind(id, playInUrl, photoId, jpeg.toHex(), PHOTOS_PER_PLAY),
      photosOf(db, id, playInUrl),
    ]);
    if (!saved.results.some(photo => photo.id === photoId)) return send(409, { error: `A game can have up to ${PHOTOS_PER_PLAY} photos.` });
    return send(200, { photos: saved.results });
  }
  // Removing one that's gone already is fine: a friend may have been first.
  if (method === 'DELETE' && photoId) {
    const [, left] = await db.batch([
      db.prepare('DELETE FROM photos WHERE group_id = ? AND play_id = ? AND id = ?').bind(id, playInUrl, photoId),
      photosOf(db, id, playInUrl),
    ]);
    return send(200, { photos: left.results });
  }
  if (method === 'POST' && url.pathname.endsWith('/rename')) {
    const name = text((await readBody(request))?.name, 60);
    if (!name) return send(400, { error: 'Enter a group name.' });
    await db.prepare('UPDATE groups SET name = ? WHERE id = ?').bind(name, id).run();
    return send(200, await readGroup(db, { ...group, name }));
  }
  // How long the seasons of the race are, or 0 for no seasons. It changes how games are counted, never the games.
  if (method === 'PUT' && url.pathname.endsWith('/seasons')) {
    const months = (await readBody(request))?.months;
    if (![0, 3, 6, 12].includes(months)) return send(400, { error: 'Pick how long a season lasts.' });
    await db.prepare('UPDATE groups SET season_months = ? WHERE id = ?').bind(months, id).run();
    return send(200, await readGroup(db, { ...group, seasonMonths: months }));
  }
  if (method === 'POST' && url.pathname.endsWith('/plays')) {
    const body = await readBody(request);
    const playId = body?.id ?? randomId(12);
    if (typeof playId !== 'string' || !/^[a-f0-9]{24}$/.test(playId)) return send(400, { error: 'Invalid request.' });
    const details = readPlay(body);
    const tags = body.tags === undefined ? [] : [saveTags(db, id, details.game, readTags(body.tags), { onlyIfNone: true })];
    const scoring = body.lowestWins === undefined ? [] : [saveScoring(db, id, details.game, readScoring(body.lowestWins))];
    // The page picks the id, so a retry after a lost reply updates the game instead of adding it again.
    const saved = await db.batch([db.prepare('INSERT INTO plays (group_id, id, details) VALUES (?, ?, ?) ON CONFLICT (group_id, id) DO UPDATE SET details = excluded.details')
      .bind(id, playId, JSON.stringify(details)), noteChange(db, id, playId, 'logged', body), ...tags, ...scoring, changesOf(db, id, playId)]);
    return send(201, { ...withPlaces({ id: playId, places: [], ...details }), changes: saved.at(-1).results });
  }
  if (method === 'PUT' && playInUrl) {
    const body = await readBody(request);
    const details = readPlay(body);
    const tags = body.tags === undefined ? null : readTags(body.tags);
    const scoring = body.lowestWins === undefined ? [] : [saveScoring(db, id, details.game, readScoring(body.lowestWins))];
    const plays = await readPlays(db, id);
    const before = plays.find(play => play.id === playInUrl);
    if (!before) return send(404, { error: 'Play not found.' });
    // A page that was opened before notes existed doesn't send them, so keep what's there.
    if (body.note === undefined) details.note = before.note;
    details.places = keptPlaces(before, details);
    // A corrected name keeps its ratings, unless the old name is still in use for another play.
    const corrected = !sameName(before.game, details.game) && !plays.some(play => play !== before && sameName(play.game, before.game));
    // Where the new name has a rating too, that one stays if the game is still played, and is a leftover if not.
    const clash = plays.some(play => sameName(play.game, details.game)) ? 'IGNORE' : 'REPLACE';
    const updates = [
      db.prepare('UPDATE plays SET details = ? WHERE group_id = ? AND id = ?').bind(JSON.stringify(details), id, playInUrl),
      ...(corrected ? [db.prepare(`UPDATE OR ${clash} ratings SET game = ? WHERE group_id = ? AND game = ?`).bind(details.game.toLowerCase(), id, before.game.toLowerCase())] : []),
    ];
    // The page says when the old name was only a typo. Then its place on the list and its owners move along too.
    if (corrected && body.misspelled === true) {
      const names = [details.game.toLowerCase(), before.game.toLowerCase()];
      if (await isListed(db, id, before.game)) updates.push(listGame(db, id, details.game), unlistGame(db, id, before.game));
      updates.push(
        db.prepare('UPDATE OR IGNORE owners SET game = ? WHERE group_id = ? AND game = ?').bind(names[0], id, names[1]),
        db.prepare('DELETE FROM owners WHERE group_id = ? AND game = ?').bind(id, names[1]));
    }
    // Saving without changing anything, or again after a lost reply, isn't worth a mention.
    // Photos are sent on their own, so the page says when they change.
    const same = body.photosChanged !== true && Object.keys(details).every(key => JSON.stringify(details[key]) === JSON.stringify(before[key]));
    const saved = await db.batch([...updates, ...scoring, ...(same ? [] : [noteChange(db, id, playInUrl, 'changed', body)]), changesOf(db, id, playInUrl)]);
    if (!saved[0].meta.changes) return send(404, { error: 'Play not found.' });
    if (tags) await saveTags(db, id, details.game, tags, { onlyIfNone: true }).run();
    return send(200, { ...withPlaces({ id: playInUrl, ...details }), changes: saved.at(-1).results });
  }
  // Changes only what happened, so whatever a friend is changing about the game at the same moment stays.
  if (method === 'PATCH' && playInUrl) {
    const body = await readBody(request);
    if (typeof body?.note !== 'string') return send(400, { error: 'Invalid request.' });
    const find = async () => (await readPlays(db, id)).find(play => play.id === playInUrl);
    const note = text(body.note, 500);
    const before = await find();
    if (!before) return send(404, { error: 'Play not found.' });
    const [{ meta }, ...rest] = await db.batch([
      db.prepare("UPDATE plays SET details = json_set(details, '$.note', ?) WHERE group_id = ? AND id = ?").bind(note, id, playInUrl),
      ...(note === before.note ? [] : [noteChange(db, id, playInUrl, 'changed', body)]),
      changesOf(db, id, playInUrl),
    ]);
    const play = meta.changes && await find();
    if (!play) return send(404, { error: 'Play not found.' });
    return send(200, { ...withPlaces(play), changes: rest.at(-1).results });
  }
  // Only used by pages that were opened before /edit-game existed, like /owners and /rename-game.
  if (method === 'PUT' && url.pathname.endsWith('/tags')) {
    const body = await readBody(request);
    const game = text(body?.game, 80);
    if (!game) return send(400, { error: 'Enter a game.' });
    await saveTags(db, id, game, readTags(body.tags)).run();
    return send(200, await readGroup(db, group));
  }
  // Puts a game on the list before anyone has played it, with its types, owners and which score wins if they said. Adding it again changes nothing.
  if (method === 'POST' && url.pathname.endsWith('/add-game')) {
    const body = await readBody(request);
    const game = text(body?.game, 80);
    if (!game) return send(400, { error: 'Enter the name of a game.' });
    const tags = readTags(body.tags ?? []);
    const { add } = readOwners({ add: body.owners });
    if (!add.length) return send(400, { error: 'Choose or add at least one owner.' });
    const lowest = body.lowestWins === undefined ? null : readScoring(body.lowestWins);
    // A friend may just have added or logged it. Then the types they gave it stay, and that the lowest score wins if they said so.
    const known = Boolean(await isListed(db, id, game)) || (await readPlays(db, id)).some(play => sameName(play.game, game));
    await db.batch([listGame(db, id, game), ...(tags.length ? [saveTags(db, id, game, tags, { onlyIfNone: known })] : []), ...(lowest || (lowest === false && !known) ? [saveScoring(db, id, game, lowest)] : []), ...saveOwners(db, id, game, { add, remove: [] })]);
    return send(200, await readGroup(db, group));
  }
  // Takes it off again, with its owners. Its tags stay, and so does everything that was logged: a game that was played is always on the list.
  if (method === 'POST' && url.pathname.endsWith('/remove-game')) {
    const game = text((await readBody(request))?.game, 80);
    if (!game) return send(400, { error: 'Enter the name of a game.' });
    const played = (await readPlays(db, id)).some(play => sameName(play.game, game)); // A friend may just have logged it.
    await db.batch([unlistGame(db, id, game), ...(played ? [] : [db.prepare('DELETE FROM owners WHERE group_id = ? AND game = ?').bind(id, game.toLowerCase())])]);
    return send(200, await readGroup(db, group));
  }
  // Changes a game's name, types, owners and which score wins together, or nothing at all. What isn't sent stays as it is.
  if (method === 'POST' && /\/(edit|rename)-game$/.test(url.pathname)) {
    const body = await readBody(request);
    const from = text(body?.from, 80);
    const to = text(body?.to, 80);
    if (!from || !to) return send(400, { error: 'Enter the name of a game.' });
    const tags = body.tags === undefined ? null : readTags(body.tags);
    const owners = readOwners(body);
    const scoring = body.lowestWins === undefined ? [] : [saveScoring(db, id, to, readScoring(body.lowestWins))];
    const plays = await readPlays(db, id);
    const known = async game => plays.some(play => sameName(play.game, game)) || Boolean(await isListed(db, id, game));
    if (!await known(from)) return send(404, { error: 'That game isn’t in this group any more.' });
    // Two games can't become one this way, because nobody could tell them apart again.
    if (!sameName(from, to) && await known(to)) return send(409, { error: `You already have ${to}. Pick another name.` });
    const changes = [...(from === to ? [] : await renameGame(db, id, plays, from, to)), ...(tags ? [saveTags(db, id, to, tags)] : []), ...scoring, ...saveOwners(db, id, to, owners)];
    if (changes.length) await db.batch(changes);
    return send(200, await readGroup(db, group));
  }
  // Adds people before they've played. Adding someone again changes nothing.
  if (method === 'POST' && url.pathname.endsWith('/add-players')) {
    const body = await readBody(request);
    const names = Array.isArray(body?.names) ? body.names.map(name => text(name, 40)).filter(Boolean) : [];
    if (!names.length) return send(400, { error: 'Enter a name.' });
    if (names.length > 20) return send(400, { error: 'You can add up to 20 people at once.' });
    await db.batch(names.map(name => db.prepare('INSERT INTO players (group_id, player, name) VALUES (?, ?, ?) ON CONFLICT (group_id, player) DO NOTHING').bind(id, name.toLowerCase(), name)));
    return send(200, await readGroup(db, group));
  }
  // Takes someone who hasn't played off again, with everything that was theirs.
  if (method === 'POST' && url.pathname.endsWith('/remove-player')) {
    const name = text((await readBody(request))?.name, 40);
    if (!name) return send(400, { error: 'Enter a name.' });
    const played = (await readPlays(db, id)).some(play => playedIn(play, name)); // A friend may just have logged their first game.
    if (!played) await db.batch(['players', 'owners', 'pieces', 'ratings'].map(table => db.prepare(`DELETE FROM ${table} WHERE group_id = ? AND player = ?`).bind(id, name.toLowerCase())));
    return send(200, await readGroup(db, group));
  }
  // Says who owns a game, or doesn't any more.
  if (method === 'PUT' && url.pathname.endsWith('/owners')) {
    const body = await readBody(request);
    const game = text(body?.game, 80);
    if (!game) return send(400, { error: 'Invalid request.' });
    const changes = saveOwners(db, id, game, readOwners(body));
    // A friend may have taken it off, or corrected its name.
    if (!await isListed(db, id, game) && !(await readPlays(db, id)).some(play => sameName(play.game, game))) return send(404, { error: 'That game isn’t in this group any more.' });
    if (changes.length) await db.batch(changes);
    return send(200, await readGroup(db, group));
  }
  if (method === 'PUT' && url.pathname.endsWith('/piece')) {
    const body = await readBody(request);
    const player = text(body?.name, 40);
    const { color, shape } = body ?? {};
    const inRange = (value, count) => Number.isInteger(value) && value >= 0 && value < count;
    if (!player || !inRange(color, 8) || !inRange(shape, 6)) return send(400, { error: 'Invalid request.' });
    const plays = await readPlays(db, id);
    if (!await isPlayer(db, id, plays, player)) return send(404, { error: 'That player isn’t in this group any more.' });
    // Someone who isn't in the group any more doesn't need theirs.
    const owner = await db.prepare('SELECT player FROM pieces WHERE group_id = ? AND color = ? AND shape = ?').bind(id, color, shape).first();
    if (owner && !await isPlayer(db, id, plays, owner.player)) await db.prepare('DELETE FROM pieces WHERE group_id = ? AND player = ?').bind(id, owner.player).run();
    try {
      await db.prepare('INSERT INTO pieces (group_id, player, color, shape) VALUES (?, ?, ?, ?) ON CONFLICT (group_id, player) DO UPDATE SET color = excluded.color, shape = excluded.shape')
        .bind(id, player.toLowerCase(), color, shape).run();
    } catch (error) {
      if (/UNIQUE/.test(error.message)) return send(409, { error: 'Someone just chose that piece. Pick another one.' });
      throw error;
    }
    return send(200, await readGroup(db, group));
  }
  if (method === 'PUT' && url.pathname.endsWith('/rating')) {
    const body = await readBody(request);
    const player = text(body?.name, 40);
    const game = text(body?.game, 80);
    const { stars } = body ?? {};
    if (!player || !game || !Number.isInteger(stars) || stars < 0 || stars > 5) return send(400, { error: 'Invalid request.' });
    const plays = await readPlays(db, id);
    if (!await isPlayer(db, id, plays, player)) return send(404, { error: 'That player isn’t in this group any more.' });
    if (!plays.some(play => sameName(play.game, game))) return send(404, { error: 'That game isn’t in this group any more.' });
    const key = [id, game.toLowerCase(), player.toLowerCase()];
    // No stars takes a rating back.
    await (stars
      ? db.prepare('INSERT INTO ratings (group_id, game, player, stars) VALUES (?, ?, ?, ?) ON CONFLICT (group_id, game, player) DO UPDATE SET stars = excluded.stars').bind(...key, stars)
      : db.prepare('DELETE FROM ratings WHERE group_id = ? AND game = ? AND player = ?').bind(...key)).run();
    return send(200, await readGroup(db, group));
  }
  if (method === 'POST' && url.pathname.endsWith('/new-link')) {
    // The page picks the key, so it can still get in if the reply is lost.
    const key = (await readBody(request))?.key;
    if (typeof key !== 'string' || !/^[a-f0-9]{48}$/.test(key)) return send(400, { error: 'Invalid request.' });
    // Only from the link they came with, so two people replacing it at once can't overwrite each other.
    const { meta } = await db.prepare(`UPDATE groups SET edit_key = ?1 WHERE id = ?2 AND COALESCE(edit_key, id) = ?3
      AND NOT EXISTS (SELECT 1 FROM groups WHERE id = ?1 OR edit_key = ?1 OR view_key = ?1)`).bind(key, id, match[1]).run();
    if (!meta.changes) return await findGroup(db, match[1]) ? send(409, { error: 'That link is taken. Please try again.' }) : send(404, NO_GROUP);
    return send(200, await readGroup(db, { ...group, canEdit: true }));
  }
  if (method === 'POST' && url.pathname.endsWith('/rename-player')) {
    const body = await readBody(request);
    const from = text(body?.from, 40);
    const to = text(body?.to, 40);
    if (!from || !to) return send(400, { error: 'Enter a name.' });
    const plays = await readPlays(db, id);
    if (!await isPlayer(db, id, plays, from)) return send(404, { error: 'That player isn’t in this group any more.' });
    const taken = await isPlayer(db, id, plays, to);
    if (!sameName(from, to) && taken) {
      if (body.merge !== true) return send(409, { error: `${to} is already in this group.` });
      const both = plays.find(play => playedIn(play, from) && playedIn(play, to));
      if (both) return send(409, { error: `${from} and ${to} played ${both.game} together, so they can’t be the same person.` });
    }
    await renamePlayer(db, id, plays, from, to, taken);
    return send(200, await readGroup(db, group));
  }
  if (method === 'DELETE' && playInUrl) {
    const [{ meta }] = await db.batch([
      db.prepare('DELETE FROM plays WHERE group_id = ? AND id = ?').bind(id, playInUrl),
      db.prepare('DELETE FROM changes WHERE group_id = ? AND play_id = ?').bind(id, playInUrl),
      db.prepare('DELETE FROM photos WHERE group_id = ? AND play_id = ?').bind(id, playInUrl),
    ]);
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
