// Works things out from the logged games. Nothing here touches the page, so the tests can run it too.

// Names match in any case.
function same(name) {
  return name.toLowerCase();
}

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const EVENING_ENDS = 5; // Until 5 in the morning it's still the evening before.

// The day an evening started on.
function eveningAt(time = new Date()) {
  const start = new Date(time);
  start.setHours(start.getHours() - EVENING_ENDS);
  return localDate(start);
}

// When this evening is over.
function eveningEnd(time = new Date()) {
  const end = new Date(time);
  if (end.getHours() >= EVENING_ENDS) end.setDate(end.getDate() + 1);
  end.setHours(EVENING_ENDS, 0, 0, 0);
  return end;
}

// Which evening a game belongs to. One that was logged as today's just after midnight is still part of the evening before.
function eveningOf(group, play) {
  const logged = (group.changes ?? []).find(change => change.play === play.id && change.kind === 'logged');
  const at = logged && new Date(logged.at);
  return at && localDate(at) === play.date ? eveningAt(at) : play.date;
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

// Everyone who played, and then the people who haven't yet but were added or own a game. An older server doesn't send any.
function playersOf(group) {
  const players = new Map(standings(group.plays).map(player => [same(player.name), player]));
  for (const { name } of [...(group.players ?? []), ...(group.owners ?? [])]) {
    if (!players.has(same(name))) players.set(same(name), { name, plays: 0, wins: 0 });
  }
  return [...players.values()];
}

// The season a day falls in, when each lasts this many months. The first one of a year starts on January 1.
function seasonOf(day, months) {
  const [year, month] = day.split('-').map(Number);
  const first = Math.floor((month - 1) / months) * months; // January is 0.
  const date = (index, number) => `${day.slice(0, 4)}-${String(index + 1).padStart(2, '0')}-${String(number).padStart(2, '0')}`;
  const last = first + months - 1;
  const called = index => new Date(2000, index, 1).toLocaleDateString('en', { month: 'short' });
  return {
    start: date(first, 1),
    end: date(last, new Date(Date.UTC(year, last + 1, 0)).getUTCDate()),
    name: months === 12 ? String(year) : `${called(first)}–${called(last)} ${year}`,
  };
}

// The seasons before this one that have games in them, latest first.
function pastSeasons(plays, months, today) {
  const seasons = new Map(plays.map(({ date }) => seasonOf(date, months)).map(season => [season.start, season]));
  return [...seasons.values()].filter(({ end }) => end < today).sort((a, b) => b.start.localeCompare(a.start));
}

// Fewer games than this in a season is too few for a trophy.
const TROPHY_GAMES = 5;

// Who won each season that's over, latest first: whoever had the most wins, and everyone who tied for that.
// It's worked out from the games every time, so a trophy moves along when one of them changes.
function seasonChampions(plays, months, today) {
  return pastSeasons(plays, months, today).flatMap(season => {
    const games = plays.filter(({ date }) => date >= season.start && date <= season.end);
    const ranked = standings(games);
    const most = ranked[0].wins;
    if (games.length < TROPHY_GAMES || !most) return [];
    return [{ ...season, games: games.length, wins: most, champions: ranked.filter(({ wins }) => wins === most).map(({ name }) => name) }];
  });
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

// Inventory only shows games that someone owns.
function inventoryGames(group) {
  const owned = new Set((group.owners ?? []).map(({ game }) => game));
  return gamesOf(group).filter(({ name }) => owned.has(same(name)));
}

// Show recently played inventory games first, then fill spare slots with unplayed ones.
function recentGames(group) {
  const inventory = inventoryGames(group);
  const owned = new Set(inventory.map(({ name }) => same(name)));
  const recent = new Map();
  for (const { game } of [...group.plays].reverse()) {
    const key = same(game);
    if (owned.has(key) && !recent.has(key)) recent.set(key, game);
    if (recent.size === 6) break;
  }
  const unplayed = inventory.filter(({ plays }) => !plays).map(({ name }) => name);
  return [...recent.values(), ...unplayed].slice(0, 6);
}

// Each game on the list, with one time it was played, so it can be found again after someone renames it.
function gamesOnList(group) {
  return gamesOf(group).map(({ name }) => [name, group.plays.find(({ game }) => same(game) === same(name))?.id ?? '']);
}

// What these games are called now. `known` is the list as it was when they were picked.
// One that was on it and can't be found is left out. One they typed themselves stays.
function currentNames(group, games, known) {
  const listed = new Map(gamesOf(group).map(({ name }) => [same(name), name]));
  const names = games.map(game => {
    if (listed.has(same(game))) return listed.get(same(game));
    const entry = known?.find(([name]) => same(name) === same(game));
    return entry ? group.plays.find(({ id }) => id === entry[1])?.game : game;
  }).filter(Boolean);
  return [...new Map(names.map(name => [same(name), name])).values()];
}

// A game's tags belong to the game, not to one time it was played.
function tagsOf(group, game) {
  return group.games.find(entry => entry.name === same(game))?.tags || [];
}

// Whether the lowest score wins, as in golf. An older server doesn't say.
function lowestWins(group, game) {
  return group.games.find(entry => entry.name === same(game))?.lowestWins === true;
}

function isTagged(group, game, tag) {
  return tagsOf(group, game).some(other => same(other) === same(tag));
}

// Who owns a game, under the names people use now. An older server doesn't send any.
function ownersOf(group, game) {
  const players = new Map(playersOf(group).map(({ name }) => [same(name), name]));
  return (group.owners ?? []).filter(entry => entry.game === same(game)).map(({ name }) => players.get(same(name))).sort((a, b) => a.localeCompare(b));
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
  return inventoryGames(group).flatMap(({ name }) => {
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

// Who has the best score, if that's better than one of the winners has. The best is the highest, or the lowest if `lowest`. Winners without a score aren't checked, and
// someone can share the best score without winning, because of tiebreakers.
function outscored(players, winners, scores, lowest = false) {
  const won = new Set(winners.map(same));
  const top = Math[lowest ? 'min' : 'max'](...scores.filter(score => score !== null));
  const beaten = players.some((name, index) => won.has(same(name)) && (scores[index] ?? null) !== null && scores[index] !== top);
  return beaten ? players.filter((name, index) => scores[index] === top) : [];
}

// Where someone finished, or null if nobody can tell. The server works places out from the scores.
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
  const names = new Map(playersOf(group).map(({ name }) => [same(name), name]));
  return (group.ratings ?? []).filter(rating => rating.game === same(game) && names.has(rating.player))
    .map(({ player, stars }) => ({ name: names.get(player), stars }))
    .sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));
}

// The games someone owns, under the names people use now.
function ownedGames(group, name) {
  return gamesOf(group).map(({ name: game }) => game).filter(game => ownersOf(group, game).some(owner => same(owner) === same(name)));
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

const listNames = names => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
const times = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

// Everyone who shares the highest number, unless it's too low or shared by too many.
function topOf(entries, least, crowd = Infinity) {
  const most = Math.max(...entries.map(({ number }) => number));
  const best = entries.filter(({ number }) => number === most);
  return most >= least && best.length <= crowd ? best : [];
}

// Who won the most of these games, if anyone won.
function mostWins(plays, title) {
  const winners = topOf(standings(plays).map(({ name, wins }) => ({ name, number: wins })), 1);
  if (!winners.length) return [];
  const names = winners.map(({ name }) => name);
  const crowd = names.length > 3;
  return [{ emoji: '👑', title, who: crowd ? [] : names, headline: crowd ? `${names.length} players tied` : listNames(names), words: `${times(winners[0].number, 'win')}${names.length > 1 ? ' each' : ''}` }];
}

// The longest note, because that's probably the best story.
function bestStory(plays) {
  const [story] = plays.filter(({ note }) => note).sort((a, b) => b.note.length - a.note.length);
  return story ? [{ emoji: '📖', title: 'One for the books', who: [], headline: story.game, words: `“${[...story.note].length > 160 ? `${[...story.note].slice(0, 157).join('').trim()}…` : story.note}”` }] : [];
}

// Titles that someone else holds since these games. A game's first champion took it from nobody, so that isn't one.
function titleChanges(group, plays) {
  const tonight = new Set(plays);
  const earlier = group.plays.filter(play => !tonight.has(play));
  const spelled = new Map(standings(group.plays).map(({ name }) => [same(name), name]));
  return gamesPlayed(plays).flatMap(({ name: game }) => {
    const [before, after] = [earlier, group.plays].map(some => championsOf(some, game).map(({ name }) => same(name)));
    const names = keys => keys.map(key => spelled.get(key));
    const won = after.filter(key => !before.includes(key));
    const lost = before.filter(key => !after.includes(key));
    const kept = after.filter(key => before.includes(key));
    if (!before.length || (!won.length && !lost.length)) return [];
    const words = !won.length ? `Doesn’t share the title with ${listNames(names(lost))} any more`
      : lost.length ? `Took the title from ${listNames(names(lost))}` : `Now ${won.length > 1 ? 'share' : 'shares'} the title with ${listNames(names(kept))}`;
    const who = names(won.length ? won : kept);
    return [{ emoji: '🏆', title: `${game} champion${who.length > 1 ? 's' : ''}`, who, headline: listNames(who), words }];
  });
}

// The recap of one evening. The other awards need more games than that. `tell` says in words how a game went.
function nightAwards(group, plays, tell) {
  if (!plays.length) return [];
  const games = gamesPlayed(plays);
  const played = { emoji: '🎲', title: 'What we played', who: [], headline: listNames(games.map(({ name }) => name)), words: plays.map(play => `${games.length > 1 ? `${play.game}: ` : ''}${tell(play)}.`).join(' ') };
  return [...mostWins(plays, 'Winner of the night'), played, ...titleChanges(group, plays), ...bestStory(plays)];
}

// The biggest thing a win changed, to follow "Sam wins Azul", or '' if nothing did. `plays` include the new one.
// Rarest first: a long streak ends, someone pulls ahead of a rival, a title changes hands. Everything is worked out from
// all the games, so one that's logged late only claims what's still true.
function whatChanged(plays, play) {
  const { game, players, winners, team } = play;
  const before = plays.filter(({ id }) => id !== play.id);
  const isIn = (names, name) => names.some(other => same(other) === same(name));
  const losers = players.filter(name => !isIn(winners, name));
  if (!winners.length) return '';
  const verb = (one, many) => (winners.length === 1 ? one : many);

  const [ended] = losers.map(name => ({ name, streak: streaksOf(before, name).current, now: streaksOf(plays, name).current }))
    .filter(({ streak, now }) => streak >= 3 && !now).sort((a, b) => b.streak - a.streak);
  if (ended) return `and ${verb('ends', 'end')} ${ended.name}’s streak of ${ended.streak}`;

  // Only when they were level before. The first few wins between two people say little.
  const [passed] = winners.length > 1 ? [] : losers.map(name => ({ name, wins: headToHead(plays, winners[0], name).wins }))
    .filter(({ wins: [ours, theirs] }) => theirs >= 2 && ours === theirs + 1).sort((a, b) => b.wins[0] - a.wins[0]);
  if (passed) return `and now leads ${passed.name} ${passed.wins.join('–')}`;

  const holders = championsOf(before, game).map(({ name }) => name);
  const champions = championsOf(plays, game).map(({ name }) => name);
  const isNew = champions.some(name => !isIn(holders, name)) || champions.length < holders.length;
  // The last game played decides the title, which may not be this one.
  if (team || !holders.length || !isNew || champions.length !== winners.length || !champions.every(name => isIn(winners, name))) return '';
  if (!holders.some(name => isIn(winners, name))) return `and ${verb('takes', 'take')} the title from ${holders.length > 3 ? `${holders.length} players` : listNames(holders)}`;
  return verb('and has the title alone now', 'and now share the title');
}

// The awards for a stretch of games, leaving out any that nobody earned. `who` are the players each one is about.
function recapAwards(group, plays) {
  const awards = [];
  const ranked = standings(plays);
  const add = (emoji, title, who, headline, words) => awards.push({ emoji, title, who, headline, words });
  awards.push(...mostWins(plays, 'Top of the table'));

  // The biggest jump from the first half of someone's games to the second.
  const improved = ranked.flatMap(({ name }) => {
    const own = inOrder(plays).filter(play => play.players.some(player => same(player) === same(name)));
    if (own.length < 4) return [];
    const half = Math.floor(own.length / 2);
    const won = some => some.filter(play => wonBy(play, name)).length;
    const [early, late] = [won(own.slice(0, half)), won(own.slice(half))];
    return [{ name, number: late / (own.length - half) - early / half, words: `Won ${early} of the first ${half}, then ${late} of the last ${own.length - half}` }];
  });
  const [riser] = topOf(improved, 0.2, 1);
  if (riser) add('📈', 'Most improved', [riser.name], riser.name, riser.words);

  const rivalry = biggestRivalry(plays);
  if (rivalry?.heat) add('⚔️', 'Biggest rivalry', rivalry.names, rivalry.names.join(' vs. '), `${rivalry.wins.join(' – ')} in ${times(rivalry.together, 'game')} together`);

  const seconds = topOf(ranked.map(({ name }) => ({ name, number: plays.filter(play => placeOf(play, name) === 2).length })), 2, 1);
  if (seconds.length) add('🥈', 'So close', [seconds[0].name], seconds[0].name, `Came 2nd ${seconds[0].number} times`);

  const [regular] = topOf(ranked.map(({ name, plays: number }) => ({ name, number })), 3, 1);
  if (regular && regular.number * 2 >= plays.length) add('🪑', 'Always at the table', [regular.name], regular.name, `Played ${regular.number} of ${times(plays.length, 'game')}`);

  const favourites = topOf(gamesPlayed(plays).map(({ name, plays: number }) => ({ name, number })), 2, 3);
  if (favourites.length) add('🎲', 'Most played', [], listNames(favourites.map(({ name }) => name)), `${favourites[0].number} times${favourites.length > 1 ? ' each' : ''}`);

  const [loved] = gamesPlayed(plays).map(({ name }) => ({ name, ratings: ratingsOf(group, name) }))
    .filter(({ ratings }) => ratings.length > 1 && averageStars(ratings) >= 3.5)
    .sort((a, b) => averageStars(b.ratings) - averageStars(a.ratings) || b.ratings.length - a.ratings.length);
  if (loved) add('⭐', 'Best loved', [], loved.name, `${averageStars(loved.ratings).toFixed(1)} stars from ${loved.ratings.length} players`);

  awards.push(...bestStory(plays));
  return awards;
}
