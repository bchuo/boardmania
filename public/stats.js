// Works things out from the logged games. Nothing here touches the page, so the tests can run it too.

// Names match in any case.
function same(name) {
  return name.toLowerCase();
}

function wonBy(play, name) {
  return play.winners.some(winner => same(winner) === same(name));
}

function standings(plays) {
  const players = new Map();
  for (const play of plays) {
    for (const name of play.players) {
      const player = players.get(same(name)) || { name, plays: 0, wins: 0 };
      player.plays++;
      if (wonBy(play, name)) player.wins++;
      players.set(same(name), player);
    }
  }
  return [...players.values()].sort((a, b) => b.wins - a.wins || b.plays - a.plays || a.name.localeCompare(b.name));
}

// Every game that was played, most played first.
function gamesPlayed(plays) {
  const games = new Map();
  for (const { game, date } of plays) {
    const entry = games.get(same(game)) || { name: game, plays: 0, last: date };
    entry.plays++;
    if (date > entry.last) entry.last = date;
    games.set(same(game), entry);
  }
  return [...games.values()].sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name));
}

// A name without capitals, accents, spaces or punctuation (but with symbols, as in "Uno+"), so "Ticket-to-Ride" and "ticket to ride" are alike.
function plain(name) {
  // Only Latin, Greek and Cyrillic accents go. In Japanese or Hindi, say, the marks make it another word.
  return name.normalize('NFD').toLowerCase().replace(/[\u0300-\u036f\ufe0e\ufe0f]|[^\p{L}\p{M}\p{N}\p{S}]/gu, '');
}

// How many letters you'd have to add, drop, change or swap with a neighbour to get from one word to the other.
function typos(a, b) {
  const rows = [Array.from({ length: b.length + 1 }, (_, index) => index)];
  for (let i = 1; i <= a.length; i++) {
    rows.push([i]);
    for (let j = 1; j <= b.length; j++) {
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? rows[i - 2][j - 2] + 1 : Infinity;
      rows[i].push(Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), swapped));
    }
  }
  return rows[a.length][b.length];
}

// Past games that could be what they're typing, best first. Forgives a typo or two in longer names.
function matchingGames(plays, typed) {
  const wanted = plain(typed);
  if (!wanted) return [];
  const allowed = wanted.length < 4 ? 0 : wanted.length < 8 ? 1 : 2;
  return gamesPlayed(plays).flatMap(({ name }) => {
    const known = plain(name);
    if (known.startsWith(wanted)) return [{ name, rank: 0 }];
    if (wanted.length > 1 && known.includes(wanted)) return [{ name, rank: 1 }];
    const off = Math.min(typos(wanted, known), typos(wanted, known.slice(0, wanted.length)));
    return off <= allowed ? [{ name, rank: 1 + off }] : [];
  }).sort((a, b) => a.rank - b.rank).slice(0, 5).map(({ name }) => name);
}

// Oldest first. Games on the same day stay in the order they were logged.
function inOrder(plays) {
  return plays.map((play, index) => ({ play, index }))
    .sort((a, b) => a.play.date.localeCompare(b.play.date) || a.index - b.index)
    .map(({ play }) => play);
}

// Wins in a row, over the games someone played. A tie or a team win keeps a streak going, because it counts as a win.
function streaksOf(plays, name) {
  let current = 0;
  let best = 0;
  for (const play of inOrder(plays)) {
    if (!play.players.some(player => same(player) === same(name))) continue;
    current = wonBy(play, name) ? current + 1 : 0;
    best = Math.max(best, current);
  }
  return { current, best };
}
