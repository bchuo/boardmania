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

// Those, and then the games someone added that nobody has played yet. An older server doesn't send any.
function gamesOf(group) {
  const played = gamesPlayed(group.plays);
  const known = new Set(played.map(({ name }) => same(name)));
  const unplayed = group.games.filter(({ name, listed }) => listed && !known.has(name)).map(({ listed }) => ({ name: listed, plays: 0, last: '' }));
  return [...played, ...unplayed.sort((a, b) => a.name.localeCompare(b.name))];
}

// A game's tags belong to the game, not to one time it was played.
function tagsOf(group, game) {
  return group.games.find(entry => entry.name === same(game))?.tags || [];
}

function isTagged(group, game, tag) {
  return tagsOf(group, game).some(other => same(other) === same(tag));
}

// Who owns a game, under the names people use now. An older server doesn't send any.
function ownersOf(group, game) {
  const players = new Map(standings(group.plays).map(({ name }) => [same(name), name]));
  return (group.owners ?? []).filter(entry => entry.game === same(game)).map(({ name }) => players.get(same(name)) || name).sort((a, b) => a.localeCompare(b));
}

// The tags on these games, most used first. Without `games`, that's every game that was played.
function tagsInUse(group, games = gamesPlayed(group.plays)) {
  const tags = new Map();
  for (const { name } of games) {
    for (const tag of tagsOf(group, name)) {
      const entry = tags.get(same(tag)) || { tag, games: 0 };
      entry.games++;
      tags.set(same(tag), entry);
    }
  }
  return [...tags.values()].sort((a, b) => b.games - a.games || a.tag.localeCompare(b.tag)).map(({ tag }) => tag);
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

// How many typos to forgive in a name of this length.
const typosAllowed = length => (length < 4 ? 0 : length < 8 ? 1 : 2);

// Whether two names are the same but for a typo or two.
function alike(a, b) {
  return typos(plain(a), plain(b)) <= typosAllowed(Math.min(plain(a).length, plain(b).length));
}

// The group's games that could be what they're typing, best first. Forgives a typo or two in longer names.
function matchingGames(group, typed) {
  const wanted = plain(typed);
  if (!wanted) return [];
  const allowed = typosAllowed(wanted.length);
  return gamesOf(group).flatMap(({ name }) => {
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

// How often a player wins each type of game. A game with two types counts for both.
function winsByTag(group, name) {
  const tags = new Map();
  for (const play of group.plays) {
    if (!play.players.some(player => same(player) === same(name))) continue;
    for (const tag of tagsOf(group, play.game)) {
      const entry = tags.get(same(tag)) || { tag, plays: 0, wins: 0 };
      entry.plays++;
      if (wonBy(play, name)) entry.wins++;
      tags.set(same(tag), entry);
    }
  }
  return [...tags.values()].sort((a, b) => b.plays - a.plays || a.tag.localeCompare(b.tag));
}

// 1st, 2nd, 3rd and so on. Works up to 20, the most players a game can have.
function ordinal(place) {
  return `${place}${['th', 'st', 'nd', 'rd'][place] || 'th'}`;
}

// Counts places the usual way: after two people in 1st, the next one is 3rd.
function rankPlaces(places) {
  return places.map(place => 1 + places.filter(other => other < place).length);
}

// Works out the finishing order from the scores, if the winners have the best ones. Best can be highest or lowest.
// Someone with the same score as the winner lost a tiebreaker, so they come right after.
function placesFromScores(players, winners, scores) {
  const won = new Set(winners.map(same));
  if (!won.size || scores.length !== players.length || scores.includes(null)) return [];
  for (const points of [scores.map(score => -score), scores]) {
    const best = Math.min(...points);
    if (players.every((name, index) => !won.has(same(name)) || points[index] === best)) {
      return rankPlaces(points.map((value, index) => (won.has(same(players[index])) ? -Infinity : value)));
    }
  }
  return [];
}

// The places a game was saved with, for the players it has now, or [] if they don't fit who won.
function savedPlaces(players, winners, before) {
  const won = new Set(winners.map(same));
  const places = players.map(name => placeOf(before, name));
  return places.every((place, index) => place !== null && (place === 1) === won.has(same(players[index]))) ? rankPlaces(places) : [];
}

// Everyone's place when a game is saved, or [] if nobody can tell. `before` is the game as it was, when changing one:
// places that were picked by hand stay until the scores say otherwise.
function finishingOrder(players, winners, scores, before) {
  if (!winners.length || players.length < 2) return [];
  const won = new Set(winners.map(same));
  const saved = before ? savedPlaces(players, winners, before) : [];
  const scoreBefore = name => before.scores[before.players.findIndex(player => same(player) === same(name))] ?? null;
  if (saved.length && players.every((name, index) => scoreBefore(name) === scores[index])) return saved;
  const found = placesFromScores(players, winners, scores);
  if (found.length) return found;
  // With one person left there's nothing to work out.
  if (players.length - won.size < 2) return rankPlaces(players.map(name => (won.has(same(name)) ? 1 : 2)));
  const byHand = saved.length && before.places.join() !== placesFromScores(before.players, before.winners, before.scores).join();
  return byHand ? saved : [];
}

// Where someone finished, or null if nobody wrote the order down. An older server doesn't send places.
function placeOf(play, name) {
  return play.places?.[play.players.findIndex(player => same(player) === same(name))] ?? null;
}

function averagePlace(plays, name) {
  const places = plays.map(play => placeOf(play, name)).filter(place => place !== null);
  return { plays: places.length, average: places.reduce((sum, place) => sum + place, 0) / (places.length || 1) };
}

// How someone did each time they played a game, oldest first, leaving out plays with neither a place nor a score.
function resultsIn(plays, name, game) {
  return inOrder(plays).filter(play => same(play.game) === same(game)).flatMap(play => {
    const index = play.players.findIndex(player => same(player) === same(name));
    const place = play.places?.[index] ?? null;
    const score = play.scores[index] ?? null;
    return place === null && score === null ? [] : [{ date: play.date, place, score, players: play.players.length }];
  });
}

// Did the first player do better than the second in this game? By place needs a finishing order, or one of them winning.
function beat(play, a, b, by) {
  const [placeA, placeB] = [placeOf(play, a), placeOf(play, b)];
  if (by === 'place' && placeA !== null && placeB !== null) return placeA < placeB;
  return wonBy(play, a) && !wonBy(play, b);
}

// What happened in the games two people both played. `wins` has how often each beat the other.
function headToHead(plays, a, b, by = 'wins') {
  const names = [same(a), same(b)];
  const both = plays.filter(({ players }) => {
    const there = players.map(same);
    return names.every(name => there.includes(name));
  });
  return { together: both.length, wins: [both.filter(play => beat(play, a, b, by)).length, both.filter(play => beat(play, b, a, by)).length], last: inOrder(both).at(-1) || null };
}

// The two who have beaten each other the most, back and forth. Null if nobody has met.
function biggestRivalry(plays) {
  const names = standings(plays).map(({ name }) => name);
  let best = null;
  names.forEach((a, index) => {
    for (const b of names.slice(index + 1)) {
      const { together, wins } = headToHead(plays, a, b);
      const heat = Math.min(...wins);
      if (together && (!best || heat > best.heat || (heat === best.heat && together > best.together))) best = { names: [a, b], wins, together, heat };
    }
  });
  return best;
}

const COLORS = 8;
const AUTOMATIC_SHAPES = 4; // The other shapes are only for people who choose them.

// Gives everyone a piece: the one they chose, or the next in line. `names` are in lower case, in the order they first played.
function dealPieces(names, chosen) {
  const look = ({ color, shape }) => `${color}/${shape}`;
  const inLine = index => ({ color: index % COLORS, shape: (index + Math.floor(index / COLORS)) % AUTOMATIC_SHAPES });
  const dealt = new Map(chosen.map(({ name, color, shape }) => [name, { color, shape }]));
  const taken = new Set([...dealt.values()].map(look));
  const theirs = new Set(names.flatMap((name, index) => (dealt.has(name) ? look(inLine(index)) : []))); // Free, since they chose another.
  const waiting = [];
  names.forEach((name, index) => {
    if (dealt.has(name)) return;
    const next = inLine(index);
    if (taken.has(look(next)) && index < COLORS * AUTOMATIC_SHAPES) return waiting.push([name, index]);
    dealt.set(name, next);
    taken.add(look(next));
  });
  // Someone whose piece was chosen by a friend gets a spare one. Everyone starts looking at a different spot from the
  // far end, so that one person's choice doesn't change another's piece.
  for (const [name, index] of waiting) {
    const spares = Array.from({ length: COLORS * AUTOMATIC_SHAPES }, (_, step) => inLine((2 * COLORS * AUTOMATIC_SHAPES - 1 - (index % COLORS) - step) % (COLORS * AUTOMATIC_SHAPES))).filter(piece => !taken.has(look(piece)));
    const spare = spares.find(piece => !theirs.has(look(piece))) || spares[0] || inLine(index);
    dealt.set(name, spare);
    taken.add(look(spare));
  }
  return new Map(names.map(name => [name, dealt.get(name)]));
}

// What each player gave a game, best first, with the names as they're written now.
function ratingsOf(group, game) {
  const names = new Map(standings(group.plays).map(({ name }) => [same(name), name]));
  return (group.ratings ?? []).filter(rating => rating.game === same(game) && names.has(rating.player))
    .map(({ player, stars }) => ({ name: names.get(player), stars }))
    .sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));
}

// Null if nobody has rated it.
function averageStars(ratings) {
  return ratings.length ? ratings.reduce((sum, { stars }) => sum + stars, 0) / ratings.length : null;
}

// Who holds the title in a game: whoever won it last, and everyone who tied for that win. Solo games, team games and
// games nobody won don't count. `since` is when they took it, and `defended` how often they've won it in a row since.
function championsOf(plays, game) {
  const matches = inOrder(plays).filter(play => same(play.game) === same(game) && !play.team && play.winners.length && play.players.length > 1).reverse();
  return (matches[0]?.winners || []).map(name => {
    const lost = matches.findIndex(play => !wonBy(play, name));
    const reign = matches.slice(0, lost < 0 ? matches.length : lost);
    return { name, since: reign.at(-1).date, defended: reign.length - 1 };
  });
}

function titlesOf(plays, name) {
  return gamesPlayed(plays).map(({ name: game }) => game).filter(game => championsOf(plays, game).some(champion => same(champion.name) === same(name)));
}

// The awards for a stretch of games, leaving out any that nobody earned. `who` are the players each one is about.
function recapAwards(group, plays) {
  const times = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
  const awards = [];
  const ranked = standings(plays);
  const add = (emoji, title, who, headline, words) => awards.push({ emoji, title, who, headline, words });
  const together = names => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
  // Everyone who shares the highest number, unless it's too low or shared by too many.
  const top = (entries, least, crowd = Infinity) => {
    const most = Math.max(...entries.map(({ number }) => number));
    const best = entries.filter(({ number }) => number === most);
    return most >= least && best.length <= crowd ? best : [];
  };

  const winners = top(ranked.map(({ name, wins }) => ({ name, number: wins })), 1);
  const crowd = winners.length > 3;
  if (winners.length) add('👑', 'Top of the table', crowd ? [] : winners.map(({ name }) => name), crowd ? `${winners.length} players tied` : together(winners.map(({ name }) => name)), `${times(winners[0].number, 'win')}${winners.length > 1 ? ' each' : ''}`);

  // The biggest jump from the first half of someone's games to the second.
  const improved = ranked.flatMap(({ name }) => {
    const own = inOrder(plays).filter(play => play.players.some(player => same(player) === same(name)));
    if (own.length < 4) return [];
    const half = Math.floor(own.length / 2);
    const won = some => some.filter(play => wonBy(play, name)).length;
    const [early, late] = [won(own.slice(0, half)), won(own.slice(half))];
    return [{ name, number: late / (own.length - half) - early / half, words: `Won ${early} of the first ${half}, then ${late} of the last ${own.length - half}` }];
  });
  const [riser] = top(improved, 0.2, 1);
  if (riser) add('📈', 'Most improved', [riser.name], riser.name, riser.words);

  const rivalry = biggestRivalry(plays);
  if (rivalry?.heat) add('⚔️', 'Biggest rivalry', rivalry.names, rivalry.names.join(' vs. '), `${rivalry.wins.join(' – ')} in ${times(rivalry.together, 'game')} together`);

  const seconds = top(ranked.map(({ name }) => ({ name, number: plays.filter(play => placeOf(play, name) === 2).length })), 2, 1);
  if (seconds.length) add('🥈', 'So close', [seconds[0].name], seconds[0].name, `Came 2nd ${seconds[0].number} times`);

  const [regular] = top(ranked.map(({ name, plays: number }) => ({ name, number })), 3, 1);
  if (regular && regular.number * 2 >= plays.length) add('🪑', 'Always at the table', [regular.name], regular.name, `Played ${regular.number} of ${times(plays.length, 'game')}`);

  const favourites = top(gamesPlayed(plays).map(({ name, plays: number }) => ({ name, number })), 2, 3);
  if (favourites.length) add('🎲', 'Most played', [], together(favourites.map(({ name }) => name)), `${favourites[0].number} times${favourites.length > 1 ? ' each' : ''}`);

  const [loved] = gamesPlayed(plays).map(({ name }) => ({ name, ratings: ratingsOf(group, name) }))
    .filter(({ ratings }) => ratings.length > 1 && averageStars(ratings) >= 3.5)
    .sort((a, b) => averageStars(b.ratings) - averageStars(a.ratings) || b.ratings.length - a.ratings.length);
  if (loved) add('⭐', 'Best loved', [], loved.name, `${averageStars(loved.ratings).toFixed(1)} stars from ${loved.ratings.length} players`);

  const [story] = plays.filter(({ note }) => note).sort((a, b) => b.note.length - a.note.length);
  if (story) add('📖', 'One for the books', [], story.game, `“${[...story.note].length > 160 ? `${[...story.note].slice(0, 157).join('').trim()}…` : story.note}”`);
  return awards;
}
