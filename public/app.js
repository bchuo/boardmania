const $ = selector => document.querySelector(selector);
const views = ['loading', 'home', 'oops', 'group'];
const RACE_SHORT = 5;
const NIGHTS_AT_A_TIME = 6;

let groupId = null;
let group = null;
let pieces = new Map(); // lower-case name -> which piece they play as
let positions = new Map(); // lower-case name -> last place on the track, so pieces can move from there
let wholeRace = false;
let nightsShown = NIGHTS_AT_A_TIME;
let draft = null;
let openPlay = null;
let openPlayer = null; // the player whose name is being changed
let onTable = []; // the games to choose from
let picked = ''; // the one the die chose
let twin = ''; // the name they may be the same person as
let drawnOn = ''; // the day the page was last drawn, because "Today" and "this month" move on
let toastTimer;
let opening = null; // the latest attempt to open a group
const running = new Map(); // button -> the action it's waiting for

// ---------- Small helpers ----------

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
const list = names => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dayName(day) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === localDate()) return 'Today';
  if (day === localDate(yesterday)) return 'Yesterday';
  const year = day.slice(0, 4) === localDate().slice(0, 4) ? {} : { year: 'numeric' };
  return new Date(`${day}T00:00:00`).toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric', ...year });
}

function show(view) {
  for (const name of views) $(`#${name}`).hidden = name !== view;
}

function toast(message) {
  const box = $('#toast');
  // An open dialog covers everything outside it, so the message has to go inside.
  const place = $('dialog[open]') || document.body;
  if (box.parentNode !== place) {
    box.classList.remove('on');
    place.append(box);
    box.getBoundingClientRect(); // Draw it hidden first, so it still slides in.
  }
  box.textContent = message;
  box.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('on'), 3500);
}

async function request(url, method = 'GET', body) {
  let response;
  let data;
  try {
    response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    data = await response.json();
  } catch {
    throw new Error('Can’t reach Boardmania. Check your connection and try again.');
  }
  if (!response.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: response.status });
  return data;
}

// Dialogs with several screens show one at a time. Opens the dialog if it isn't yet.
function showPart(part, heading) {
  const dialog = $(part).closest('dialog');
  for (const node of dialog.children) if (node !== $('#toast')) node.hidden = node !== $(part);
  dialog.setAttribute('aria-labelledby', heading.slice(1));
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $(heading).focus();
}

// Runs an action once at a time, so a double tap can't log a game twice.
async function busy(button, action, onError) {
  if (button.disabled) return;
  const run = {};
  running.set(button, run);
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    onError(error);
  } finally {
    if (running.get(button) === run) release(button);
  }
}

// Frees a button for a new dialog while an earlier action is still finishing.
function release(button) {
  running.delete(button);
  button.disabled = false;
}

// ---------- Groups this browser has opened ----------

function myGroups() {
  try {
    const saved = JSON.parse(localStorage.getItem('boardmania.groups'));
    return Array.isArray(saved) ? saved.filter(entry => entry && typeof entry.id === 'string' && typeof entry.name === 'string') : [];
  } catch {
    return [];
  }
}

function saveMyGroups(entries) {
  try { localStorage.setItem('boardmania.groups', JSON.stringify(entries.slice(0, 12))); } catch { /* Private browsing: the link still works. */ }
}

const remember = () => saveMyGroups([{ id: groupId, name: group.name }, ...myGroups().filter(entry => entry.id !== groupId)]);
const forget = id => saveMyGroups(myGroups().filter(entry => entry.id !== id));

// ---------- Playing pieces ----------

function assignPieces() {
  pieces = new Map();
  for (const play of group.plays) {
    for (const name of play.players) if (!pieces.has(same(name))) pieces.set(same(name), pieces.size);
  }
  // Names just added to a game that's still being logged keep a piece each, too.
  if ($('#log').open) for (const name of draft.names) if (!pieces.has(same(name))) pieces.set(same(name), pieces.size);
}

function piece(name, crown = '') {
  const index = pieces.get(same(name)) ?? pieces.size;
  const shape = (index + Math.floor(index / 8)) % 4;
  const node = svg('svg', { class: `piece c${index % 8}`, viewBox: '0 -16 40 70', 'aria-hidden': 'true' });
  const letter = svg('text', { x: 20, y: 43 });
  letter.textContent = ([...name][0] || '').toUpperCase();
  node.append(svg('use', { href: `#shape-${shape}`, y: -16, width: 40, height: 70 }), letter);
  if (crown) node.append(svg('use', { href: '#crown', class: crown, y: -16, width: 40, height: 70 }));
  return node;
}

// The crowned one stands for several winners.
function die(crowned = false) {
  const node = svg('svg', { class: crowned ? 'die crowned' : 'die', viewBox: crowned ? '0 -30 48 85' : '0 0 48 52', 'aria-hidden': 'true' });
  const pips = svg('g', { class: 'die-pips' });
  for (const [cx, cy] of [[14, 14], [34, 14], [24, 24], [14, 34], [34, 34]]) pips.append(svg('circle', { cx, cy, r: 4.5 }));
  node.append(svg('rect', { class: 'die-side', y: 4, width: 48, height: 48, rx: 12 }), svg('rect', { class: 'die-face tinted', width: 48, height: 48, rx: 12 }), pips);
  if (crowned) node.append(svg('use', { href: '#crown', x: -4, y: -26, width: 56, height: 98 }));
  return node;
}

// ---------- Group page ----------

function playsInPeriod() {
  const period = $('#period').value;
  const from = $('#period-from').value;
  const to = $('#period-to').value;
  const today = localDate();
  return group.plays.filter(({ date }) => {
    if (period === 'all') return true;
    if (period === 'custom') return (!from || date >= from) && (!to || date <= to);
    return date <= today && date.startsWith(today.slice(0, period === 'year' ? 4 : 7));
  });
}

// Their run of wins in the games that are showing, or null if they never won twice in a row.
function streakInWords(plays, name) {
  const { current, best } = streaksOf(plays, name);
  if (best < 2) return null;
  if (current < 2) return { on: false, words: `Best streak ${best}` };
  const run = `${current} wins in a row`;
  if (current < best) return { on: true, words: `${run}, best ${best}` };
  // The best one this month may not be their best ever.
  return { on: true, words: best === streaksOf(group.plays, name).best ? `${run}, a personal best` : run };
}

function renderRace() {
  const plays = playsInPeriod();
  const ranked = standings(plays);
  const most = ranked[0]?.wins || 0;
  const spaces = Math.max(5, most);
  const dots = Math.min(spaces, 12);
  const next = new Map();
  $('#custom-period').hidden = $('#period').value !== 'custom';
  const lanes = ranked.map(player => {
    const at = player.wins / spaces;
    const before = positions.get(same(player.name)) ?? at;
    next.set(same(player.name), at);
    const lane = element('li', 'lane');
    const label = element('div', 'lane-label');
    label.append(element('strong', '', player.name), element('span', '', `${count(player.wins, 'win')} in ${count(player.plays, 'game')}`));
    const track = element('div', 'track');
    track.setAttribute('aria-hidden', 'true');
    for (let dot = 0; dot <= dots; dot++) {
      const mark = element('i');
      mark.style.setProperty('--at', dot / dots);
      track.append(mark);
    }
    const marker = piece(player.name, player.wins && player.wins === most ? 'on' : '');
    marker.style.setProperty('--at', before);
    track.append(marker);
    lane.append(label);
    const streak = streakInWords(plays, player.name);
    if (streak) lane.append(element('span', streak.on ? 'streak on' : 'streak', streak.words));
    lane.append(track);
    return { lane, marker, before, at };
  });
  const short = ranked.length > RACE_SHORT + 1; // Don't hide a single player behind a button.
  const visible = wholeRace || !short ? lanes : lanes.slice(0, RACE_SHORT);
  $('#race').replaceChildren(...visible.map(({ lane }) => lane));
  $('#race').getBoundingClientRect(); // Draw the old places first, then move.
  for (const { lane, marker, before, at } of visible) {
    marker.style.setProperty('--at', at);
    if (at > before) lane.classList.add('moved');
  }
  positions = next;

  const more = $('#race-more');
  more.hidden = !short;
  more.textContent = wholeRace ? 'Show the top five' : `Show all ${ranked.length} players`;
  more.setAttribute('aria-expanded', wholeRace);

  const top = gamesPlayed(plays)[0];
  if (!group.plays.length) $('#tally').textContent = 'Nobody’s on the board yet. Log your first game and the race is on.';
  else if (!plays.length) $('#tally').textContent = 'No games in this stretch.';
  else if (top.plays === 1) $('#tally').textContent = `${count(plays.length, 'game')} played so far.`;
  else $('#tally').textContent = `${count(plays.length, 'game')} played. ${top.name} hits the table most, ${count(top.plays, 'time')} so far.`;
}

function summary(play) {
  const { players, winners, team } = play;
  if (team === 'lost') return `${list(players)} lost to the game`;
  if (!winners.length) return `${list(players)}, no winner`;
  if (players.length === 1) return `${players[0]} won solo`;
  if (team === 'won') return `${list(players)} won together`;
  const others = players.filter(name => !wonBy(play, name));
  if (winners.length === 1) return `${winners[0]} beat ${list(others)}`;
  return others.length ? `${list(winners)} tied, ahead of ${list(others)}` : `${list(winners)} tied`;
}

function renderNights() {
  const nights = new Map();
  group.plays
    .map((play, index) => ({ play, index }))
    .sort((a, b) => b.play.date.localeCompare(a.play.date) || b.index - a.index)
    .forEach(({ play }) => nights.set(play.date, [...(nights.get(play.date) || []), play]));
  $('#nights').replaceChildren(...[...nights].slice(0, nightsShown).map(([day, plays]) => {
    const night = element('section', 'night');
    night.append(element('h3', '', dayName(day)));
    for (const play of plays) {
      const button = element('button', 'play');
      const words = element('span');
      button.type = 'button';
      words.append(element('strong', '', play.game), element('small', '', summary(play)));
      button.append(play.winners.length === 1 ? piece(play.winners[0], 'on') : die(play.winners.length > 1), words);
      button.addEventListener('click', () => showPlay(play));
      night.append(button);
    }
    return night;
  }));
  $('#nights-more').hidden = nights.size <= nightsShown;
}

function render() {
  drawnOn = localDate();
  assignPieces();
  $('#group-title').textContent = group.name;
  $('#group').classList.toggle('empty', !group.plays.length);
  document.title = `${group.name} · Boardmania`;
  renderRace();
  renderNights();
}

// ---------- Getting around ----------

function goHome() {
  groupId = null;
  group = null;
  document.title = 'Boardmania';
  const mine = myGroups();
  $('#my-groups').hidden = !mine.length;
  $('#group-name-label').textContent = mine.length ? 'Or start another' : 'Name your group';
  $('#my-group-list').replaceChildren(...mine.map(({ id, name }) => {
    const item = element('li');
    const link = element('a', '', name);
    link.href = `/?group=${encodeURIComponent(id)}`;
    link.dataset.group = id;
    item.append(link);
    return item;
  }));
  $('#create-error').textContent = '';
  show('home');
}

function enterGroup(id, data) {
  groupId = id;
  group = data;
  positions = new Map();
  wholeRace = false;
  nightsShown = NIGHTS_AT_A_TIME;
  $('#period').value = 'all';
  remember();
  render();
  show('group');
  scrollTo(0, 0);
}

async function openGroup(id) {
  const attempt = opening = {};
  groupId = id;
  group = null;
  show('loading');
  try {
    const data = await request(`/api/groups/${encodeURIComponent(id)}`);
    if (groupId === id && opening === attempt) enterGroup(id, data);
  } catch (error) {
    if (groupId !== id || opening !== attempt) return;
    const missing = error.status === 404;
    if (missing) forget(id);
    $('#oops-title').textContent = missing ? 'We can’t find that group' : 'We lost the connection';
    $('#oops-text').textContent = missing ? 'Check that you have the whole link, or ask a friend to send it again.' : 'Your games are safe. Give it a moment and try again.';
    $('#oops-retry').hidden = missing;
    $('#oops-home').hidden = !missing;
    show('oops');
  }
}

function route() {
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const id = new URLSearchParams(location.search).get('group');
  if (id) openGroup(id);
  else goHome();
}

function visit(id) {
  history.pushState({}, '', id ? `/?group=${encodeURIComponent(id)}` : '/');
  if (id) openGroup(id);
  else goHome();
}

// Friends log games too, so catch up quietly when someone comes back to the page.
// Says whether the page is now up to date.
async function catchUp() {
  if (document.hidden || !group) return false;
  const id = groupId;
  const before = group;
  try {
    const data = await request(`/api/groups/${encodeURIComponent(id)}`);
    if (groupId !== id || !group) return false;
    if (group !== before) return catchUp(); // A game was logged or removed here meanwhile, so this answer may be too old.
    if (drawnOn === localDate() && JSON.stringify(data) === JSON.stringify(group)) return true;
    group = data;
    render();
    return true;
  } catch {
    return false; // The page still shows what it had.
  }
}

// ---------- Logging a game ----------

const steps = {
  1: { title: () => 'What did you play?', next: 'Next' },
  2: { title: game => `Who played${game}?`, next: 'Next' },
  3: { title: game => `Who won${game}?`, next: 'Save game' },
};

// Every change makes a new group object, so catchUp can tell that something changed.
function setPlays(plays) {
  group = { ...group, plays };
  render();
}

const logError = message => { $('#log-error').textContent = message; };

function recentGames() {
  const games = new Map();
  for (const { game } of [...group.plays].reverse()) if (!games.has(same(game))) games.set(same(game), game);
  return [...games.values()].slice(0, 6);
}

// Everyone we know, most games first.
const regulars = () => standings(group.plays).sort((a, b) => b.plays - a.plays).map(player => player.name);

// Still the same evening? Then it's probably the same people.
function tonight() {
  const last = group.plays.at(-1);
  return new Set(last?.date === localDate() ? last.players.map(same) : []);
}

// Starts with the players if they already know the game.
function startLog(game = '') {
  draft = {
    editing: false,
    // Chosen here, so trying again after a lost reply updates this game instead of adding it twice.
    id: Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join(''),
    step: 1,
    game: '',
    fresh: true, // until they choose the players
    names: regulars(),
    playing: tonight(),
    winners: new Set(),
    ending: '', // or 'won', 'lost' or 'nobody', when it didn't come down to who won
    scores: new Map(), // lower-case name -> what they typed
  };
  openLog(localDate());
  if (group.plays.some(play => same(play.game) === same(game))) {
    draft.game = game;
    goToStep(2);
    draft.fresh = true; // They haven't touched the players yet.
  } else if (game) {
    $('#game').value = game;
    afterTyping();
  }
  // A friend may have renamed someone since this page loaded, so use the latest names if they arrive in time.
  const mine = draft;
  const known = group;
  catchUp().then(() => {
    if (draft !== mine || !mine.fresh || !group || group === known) return;
    Object.assign(mine, { names: regulars(), playing: tonight() });
    if (mine.step === 2) renderPlayerTiles();
  });
}

// Opens the same three questions, already answered.
function startEdit(play) {
  const played = new Set(play.players.map(same));
  draft = {
    editing: true,
    id: play.id,
    step: 1,
    game: play.game,
    fresh: false,
    names: [...play.players, ...regulars().filter(name => !played.has(same(name)))],
    playing: played,
    winners: new Set(play.team ? [] : play.winners.map(same)),
    ending: play.team || (play.winners.length ? '' : 'nobody'),
    scores: new Map(play.scores.flatMap((score, index) => (score === null ? [] : [[same(play.players[index]), String(score)]]))),
  };
  openLog(play.date);
}

function openLog(date) {
  assignPieces();
  release($('#log-next'));
  $('#log-form').reset();
  $('#date').value = date;
  showScores(draft.scores.size > 0);
  const games = recentGames();
  $('#game-label').textContent = games.length ? 'Something else' : 'Name of the game';
  $('#game-chips').replaceChildren(...games.map(gameChip));
  $('#log').showModal();
  goToStep(1);
}

// A past game they can pick with one tap.
function gameChip(game) {
  const chip = element('button', '', game);
  chip.type = 'button';
  chip.addEventListener('click', () => {
    $('#game').value = '';
    draft.game = game;
    goToStep(2);
  });
  return chip;
}

// Offers past games that look like what's typed.
function afterTyping() {
  const typed = $('#game').value.trim();
  const matches = matchingGames(group.plays, typed);
  const exact = matches.length === 1 && matches[0] === typed;
  $('#game-matches').hidden = !matches.length || exact;
  $('#game-matches .chips').replaceChildren(...matches.map(gameChip));
}

// Uses the spelling the group already has. When fixing a game, what they type is what they get.
function spelling(typed) {
  if (draft.editing) return typed;
  const names = gamesPlayed(group.plays).map(({ name }) => name);
  // The closest match wins, so "Uno!" stays "Uno!" in a group that plays both that and "Uno".
  return names.find(name => same(name) === same(typed)) || names.find(name => plain(name) && plain(name) === plain(typed)) || typed;
}

function goToStep(step) {
  draft.step = step;
  $('#log').dataset.at = step;
  $('#log-title').textContent = steps[step].title(draft.game.length <= 24 ? ` ${draft.game}` : '');
  $('#log-next').textContent = step === 3 && draft.editing ? 'Save changes' : steps[step].next;
  $('#log-back').style.visibility = step === 1 ? 'hidden' : 'visible';
  $('#log-die').setAttribute('aria-label', `Step ${step} of 3`);
  logError('');
  if (step === 1) {
    const chips = [...$('#game-chips').children];
    for (const chip of chips) chip.setAttribute('aria-pressed', chip.textContent === draft.game);
    // The game they chose is either one of the buttons or in the box, so they can always see it.
    if (draft.game) $('#game').value = chips.some(chip => chip.textContent === draft.game) ? '' : draft.game;
    afterTyping();
  }
  if (step === 2) {
    draft.fresh = false;
    renderPlayerTiles();
  }
  if (step === 3) {
    draft.fresh = false;
    renderWinnerTiles();
  }
  $('#log-form').scrollTop = 0;
  if (step === 1 && !$('#game-chips').children.length) $('#game').focus();
  else if (step === 2 && !draft.names.length) $('#new-player').focus();
  else $('#log-title').focus();
}

function tile(name, marker, checked, onChange) {
  const label = element('label', 'tile');
  const input = element('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => { logError(''); onChange(input.checked); });
  label.append(input);
  if (marker) label.append(marker);
  label.append(name);
  return label;
}

function renderPlayerTiles() {
  $('#player-tiles').replaceChildren(...draft.names.map(name => tile(name, piece(name), draft.playing.has(same(name)), checked => {
    draft.fresh = false;
    if (checked) draft.playing.add(same(name));
    else draft.playing.delete(same(name));
  })));
}

const chosenPlayers = () => draft.names.filter(name => draft.playing.has(same(name)));

function renderWinnerTiles() {
  const players = chosenPlayers();
  const alone = players.length === 1;
  for (const winner of draft.winners) if (!players.some(name => same(name) === winner)) draft.winners.delete(winner);
  if (alone && draft.ending === 'won') draft.ending = '';
  const winnerTiles = players.map(name => tile(name, piece(name, 'crown-spot'), draft.winners.has(same(name)), checked => {
    if (checked) draft.winners.add(same(name));
    else draft.winners.delete(same(name));
    draft.ending = '';
    uncheck(endingTiles);
  }));
  const endings = alone ? { lost: 'The game won', nobody: 'Just for fun' } : { won: 'We all won', lost: 'We all lost', nobody: 'Nobody won' };
  const endingTiles = Object.entries(endings).map(([ending, words]) => {
    const node = tile(words, null, draft.ending === ending, checked => {
      draft.winners.clear();
      draft.ending = checked ? ending : '';
      uncheck([...winnerTiles, ...endingTiles.filter(other => other !== node)]);
    });
    return node;
  });
  $('#winner-tiles').replaceChildren(...winnerTiles);
  $('#ending-tiles').replaceChildren(...endingTiles);
  $('#tie-hint').hidden = alone;
  $('#score-rows').replaceChildren(...players.map(name => {
    const label = element('label', '', name);
    const input = element('input');
    input.type = 'number';
    input.step = 'any';
    input.min = -1e9;
    input.max = 1e9;
    input.autocomplete = 'off';
    input.value = draft.scores.get(same(name)) ?? '';
    input.addEventListener('input', () => { logError(''); draft.scores.set(same(name), input.value); });
    label.append(input);
    return label;
  }));
}

function uncheck(tiles) {
  for (const node of tiles) node.querySelector('input').checked = false;
}

function showScores(shown) {
  $('#open-scores').hidden = shown;
  $('#scores').hidden = !shown;
}

function addPlayers() {
  const typed = $('#new-player').value.split(',').map(name => name.trim().slice(0, 40).trim()).filter(Boolean);
  for (const name of typed) {
    if (!draft.names.some(known => same(known) === same(name))) {
      if (!pieces.has(same(name))) pieces.set(same(name), pieces.size);
      draft.names.push(name);
    }
    draft.playing.add(same(name));
  }
  $('#new-player').value = '';
  if (typed.length) { draft.fresh = false; logError(''); renderPlayerTiles(); }
  return typed.length > 0;
}

function cheer({ game, players, winners, team }) {
  if (team === 'lost') return `${game} won this time. Rematch?`;
  if (team === 'won' && players.length > 1) return `You beat ${game} together!`;
  if (winners.length > 3) return `A ${winners.length}-way tie at ${game}!`;
  if (winners.length > 1) return `${list(winners)} tie at ${game}!`;
  return winners.length ? `${winners[0]} wins ${game}!` : `${game} is in the books.`;
}

async function nextStep() {
  if (draft.step === 1) {
    const typed = $('#game').value.trim();
    if (typed) draft.game = spelling(typed);
    if (!draft.game) { logError('Pick a game or type its name.'); $('#game').focus(); return; }
    goToStep(2);
  } else if (draft.step === 2) {
    addPlayers();
    const players = chosenPlayers();
    if (!players.length) return logError('Tap everyone who played, or add a name.');
    if (players.length > 20) return logError('That’s a big table! A game can have up to 20 players.');
    goToStep(3);
  } else {
    if (!draft.winners.size && !draft.ending) return logError('Tap who won, or how it ended.');
    const badScore = [...$('#score-rows').querySelectorAll('input')].find(input => !input.validity.valid);
    if (badScore) { logError('Scores need to be numbers.'); badScore.focus(); return; }
    if (!$('#date').value) return logError('Pick the day you played.');
    const id = groupId;
    const saving = draft;
    const players = chosenPlayers();
    const score = name => draft.scores.get(same(name)) || null;
    const details = {
      game: draft.game,
      date: $('#date').value,
      players,
      winners: players.filter(name => draft.winners.has(same(name))),
      team: draft.ending === 'nobody' ? '' : draft.ending,
      scores: players.map(name => score(name) && Number(score(name))),
    };
    if (details.scores.every(value => value === null)) details.scores = []; // How the server keeps a game without scores.
    const stillOpen = () => draft === saving && $('#log').open; // They may have closed it, or started another game.
    let play;
    try {
      const plays = `/api/groups/${encodeURIComponent(id)}/plays`;
      play = saving.editing ? await request(`${plays}/${saving.id}`, 'PUT', details) : await request(plays, 'POST', { id: saving.id, ...details });
    } catch (error) {
      if (saving.editing && error.status === 404) {
        if (stillOpen()) $('#log').close();
        await catchUp();
        toast(`${saving.game} was removed by a friend, so it can’t be changed.`);
        return;
      }
      if (stillOpen()) {
        saving.unsure = true;
        throw error;
      }
      // The reply may be all that got lost, so look before saying anything.
      const current = await catchUp();
      const entry = groupId === id && group?.plays.find(({ id: playId }) => playId === saving.id);
      if (saving.editing) {
        const changed = entry && Object.keys(details).every(key => JSON.stringify(entry[key]) === JSON.stringify(details[key]));
        toast(changed ? `${saving.game} is updated.` : `${saving.game} may not have been updated. Open it again to check.`);
      } else if (entry) toast(`${saving.game} is in the books.`);
      else if (current && groupId === id) toast(`${saving.game} wasn’t saved. Please log it again.`);
      else toast(`${saving.game} may not have been saved. Reload the page before logging it again.`);
      return;
    }
    if (stillOpen()) $('#log').close();
    if (groupId !== id) return;
    if (!group) return openGroup(id); // They left and came back; what's loading may not have this game yet.
    if (saving.editing) {
      setPlays(group.plays.map(entry => (entry.id === play.id ? play : entry)));
      toast(`${play.game} is updated.`);
      return;
    }
    setPlays([...group.plays.filter(entry => entry.id !== play.id), play]);
    scrollTo(0, 0);
    toast(cheer(play));
  }
}

// ---------- One game ----------

function showPlay(play) {
  openPlay = play;
  $('#play-title').textContent = play.game;
  $('#play-date').textContent = dayName(play.date);
  $('#play-players').replaceChildren(...play.players.map((name, index) => {
    const won = wonBy(play, name);
    const score = play.scores[index] ?? null;
    const item = element('li');
    item.append(piece(name, won ? 'on' : ''), element('span', '', won ? `${name} won` : name));
    if (score !== null) item.append(element('small', '', score.toLocaleString('en')));
    return item;
  }));
  $('#play-error').textContent = '';
  askToRemove(false);
  release($('#play-remove-yes'));
  release($('#play-edit'));
  $('#play').showModal();
}

async function editPlay() {
  const shown = openPlay;
  // Start from the latest version, because a friend may have changed it. Don't wait long for a bad connection.
  await Promise.race([catchUp(), new Promise(done => { setTimeout(done, 3000); })]);
  if (openPlay !== shown || !$('#play').open) return;
  $('#play').close();
  const play = group.plays.find(entry => entry.id === shown.id);
  if (play) startEdit(play);
  else toast(`${shown.game} was removed by a friend.`);
}

function askToRemove(asking) {
  $('#play-actions').hidden = asking;
  $('#play-confirm').hidden = !asking;
}

async function removePlay() {
  const id = groupId;
  const play = openPlay;
  try {
    await request(`/api/groups/${encodeURIComponent(id)}/plays/${play.id}`, 'DELETE');
  } catch (error) {
    if (error.status !== 404) { // A 404 means a friend already removed it.
      if (openPlay.id === play.id && $('#play').open) throw error;
      const current = await catchUp();
      const gone = groupId === id && group && !group.plays.some(entry => entry.id === play.id);
      if (gone) toast(`${play.game} is off the board.`);
      else if (current && groupId === id) toast(`${play.game} wasn’t removed. Please try again.`);
      else toast(`${play.game} may not have been removed. Reload the page to check.`);
      return;
    }
  }
  if (openPlay.id === play.id) $('#play').close();
  if (groupId !== id) return;
  if (!group) return openGroup(id);
  setPlays(group.plays.filter(entry => entry.id !== play.id));
  toast(`${play.game} is off the board.`);
}

// ---------- Players ----------

function showPlayers() {
  $('#player-list').replaceChildren(...standings(group.plays).sort((a, b) => a.name.localeCompare(b.name)).map(player => {
    const item = element('li');
    const button = element('button');
    button.type = 'button';
    button.append(piece(player.name), element('strong', '', player.name), element('span', '', count(player.plays, 'game')));
    button.addEventListener('click', () => showPlayer(player));
    item.append(button);
    return item;
  }));
  showPart('#players-all', '#players-title');
}

function showPlayer(player) {
  openPlayer = player;
  release($('#player-save'));
  $('#player-title').textContent = player.name;
  $('#player-name').value = player.name;
  $('#player-error').textContent = '';
  // Two people in the same game can't be one person, so only offer the others.
  const met = new Set(group.plays.filter(play => play.players.some(name => same(name) === same(player.name))).flatMap(play => play.players.map(same)));
  const others = standings(group.plays).filter(other => !met.has(same(other.name))).sort((a, b) => a.name.localeCompare(b.name));
  $('#twins').hidden = !others.length;
  $('#twins-title').textContent = `Is ${player.name} the same person as…`;
  $('#twin-chips').replaceChildren(...others.map(({ name }) => {
    const chip = element('button', '', name);
    chip.type = 'button';
    chip.addEventListener('click', () => askToMerge(name));
    return chip;
  }));
  showPart('#player-form', '#player-title');
}

function askToMerge(name) {
  twin = name;
  release($('#merge-yes'));
  $('#merge-title').textContent = `Is ${openPlayer.name} really ${name}?`;
  $('#merge-text').textContent = `${openPlayer.name}’s ${count(openPlayer.plays, 'game')} will move to ${name}. This can’t be undone.`;
  $('#merge-error').textContent = '';
  showPart('#merge', '#merge-title');
}

async function savePlayer() {
  const to = $('#player-name').value.trim();
  const { name } = openPlayer;
  if (!to) throw new Error('Enter a name.');
  if (to === name) return showPlayers();
  const taken = same(to) !== same(name) && standings(group.plays).find(player => same(player.name) === same(to));
  if (taken) return askToMerge(taken.name);
  await renamePlayer(name, to, false);
}

async function renamePlayer(from, to, merge) {
  const id = groupId;
  const before = group;
  const player = openPlayer;
  const stillOpen = () => openPlayer === player && $('#players').open;
  const known = name => group.plays.some(play => play.players.includes(name));
  let data;
  try {
    data = await request(`/api/groups/${encodeURIComponent(id)}/rename-player`, 'POST', { from, to, merge });
  } catch (error) {
    // The reply may be all that got lost, or a friend was quicker, so look before saying anything.
    const current = await catchUp();
    if (groupId !== id || !group) return;
    if (!current || known(from) || !known(to)) {
      if (stillOpen()) throw error;
      toast(`${from} may not have been changed to ${to}.`);
      return;
    }
  }
  if (groupId !== id) return;
  if (!group) return openGroup(id);
  if (data && group === before) {
    group = data;
    render();
  } else if (data) await catchUp(); // Something else changed meanwhile, so this answer may be too old.
  if (stillOpen()) showPlayers();
  toast(merge ? `${from} is now part of ${to}.` : `${from} is now ${to}.`);
}

// ---------- Picking a game ----------

// What's on the table is remembered on this phone until tomorrow.
const tableKey = () => `boardmania.table.${groupId}`;

function gamesOnTheTable() {
  try {
    const saved = JSON.parse(localStorage.getItem(tableKey()));
    return saved?.day === localDate() && Array.isArray(saved.games) ? saved.games.filter(game => typeof game === 'string') : [];
  } catch {
    return [];
  }
}

function rememberTable() {
  try { localStorage.setItem(tableKey(), JSON.stringify({ day: localDate(), games: onTable })); } catch { /* Private browsing: they'll tap them again next time. */ }
}

function openPicker() {
  onTable = gamesOnTheTable();
  picked = '';
  $('#picker-game').value = '';
  $('#picker-error').textContent = '';
  renderPicker();
  showPart('#picker-form', '#picker-title');
}

function renderPicker() {
  const games = new Map();
  for (const game of [...gamesPlayed(group.plays).map(({ name }) => name), ...onTable]) if (!games.has(same(game))) games.set(same(game), game);
  $('#picker-chips').replaceChildren(...[...games.values()].map(game => {
    const chip = element('button', '', game);
    const ticked = () => onTable.some(other => same(other) === same(game));
    chip.type = 'button';
    chip.setAttribute('aria-pressed', ticked());
    chip.addEventListener('click', () => {
      onTable = ticked() ? onTable.filter(other => same(other) !== same(game)) : [...onTable, game];
      rememberTable();
      chip.setAttribute('aria-pressed', ticked());
      $('#picker-error').textContent = '';
    });
    return chip;
  }));
}

function addToTable() {
  const typed = $('#picker-game').value.trim();
  $('#picker-game').value = '';
  if (!typed) return false;
  const known = gamesPlayed(group.plays).find(({ name }) => same(name) === same(typed))?.name || typed;
  if (!onTable.some(game => same(game) === same(known))) onTable.push(known);
  rememberTable();
  $('#picker-error').textContent = '';
  renderPicker();
  return true;
}

function rollForGame() {
  addToTable();
  if (onTable.length < 2) {
    $('#picker-error').textContent = 'Pick at least two games to choose from.';
    return;
  }
  const choices = onTable.filter(game => game !== picked); // Rolling again always gives another game.
  picked = choices[Math.floor(Math.random() * choices.length)];
  const cube = die();
  cube.classList.add('rolling');
  $('#picked-die').replaceChildren(cube);
  $('#picked-game').textContent = picked;
  showPart('#picked', '#picked-game');
  for (const landing of $('#picked-game').getAnimations()) { landing.cancel(); landing.play(); } // Rolling again keeps the name back too.
}

// ---------- Invites ----------

const inviteLink = () => `${location.origin}/?group=${encodeURIComponent(groupId)}`;

function openInvite() {
  $('#invite-link').value = inviteLink();
  $('#invite-share').hidden = !navigator.share;
  $('#invite').showModal();
}

async function shareInvite() {
  try {
    await navigator.share({ title: `${group.name} on Boardmania`, url: inviteLink() });
    $('#invite').close();
  } catch { /* They closed the share sheet. The link is still on screen. */ }
}

async function copyInvite() {
  try {
    await navigator.clipboard.writeText(inviteLink());
    $('#invite').close();
    toast('Link copied. Send it to your friends!');
  } catch {
    $('#invite-link').focus();
    $('#invite-link').select();
  }
}

// ---------- Wiring ----------

$('#create-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = $('#group-name').value.trim();
  if (!name) {
    $('#create-error').textContent = 'Give your group a name first.';
    $('#group-name').focus();
    return;
  }
  busy(event.target.querySelector('button'), async () => {
    const { id, ...data } = await request('/api/groups', 'POST', { name });
    $('#group-name').value = '';
    history.pushState({}, '', `/?group=${id}`);
    enterGroup(id, data);
  }, error => { $('#create-error').textContent = error.message; });
});

document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="/"]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  visit(link.dataset.group);
});

$('#oops-retry').addEventListener('click', () => openGroup(groupId));
$('#period').addEventListener('change', renderRace);
$('#period-from').addEventListener('change', renderRace);
$('#period-to').addEventListener('change', renderRace);
$('#race-more').addEventListener('click', () => { wholeRace = !wholeRace; renderRace(); });
$('#nights-more').addEventListener('click', () => { nightsShown += NIGHTS_AT_A_TIME * 2; renderNights(); });

$('#open-log').addEventListener('click', () => startLog());
$('#log-back').addEventListener('click', () => goToStep(draft.step - 1));
$('#open-scores').addEventListener('click', () => { showScores(true); $('#score-rows input').focus(); });
$('#log-close').addEventListener('click', () => $('#log').close());
// After a save that seemed to fail, show whether the game made it before they log it again.
$('#log').addEventListener('close', () => { if (draft.unsure) catchUp(); });
$('#log-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#log-next'), nextStep, error => logError(error.message));
});
$('#game').addEventListener('input', () => {
  draft.game = ''; // Typing replaces an earlier choice.
  for (const chip of $('#game-chips').children) chip.setAttribute('aria-pressed', 'false');
  afterTyping();
});
$('#add-player').addEventListener('click', () => { addPlayers(); $('#new-player').focus(); });
$('#new-player').addEventListener('keydown', event => {
  if (event.key === 'Enter' && addPlayers()) event.preventDefault(); // Enter adds the name; on an empty box it goes on.
});

$('#play-close').addEventListener('click', () => $('#play').close());
$('#play-edit').addEventListener('click', event => busy(event.currentTarget, editPlay, error => { $('#play-error').textContent = error.message; }));
$('#play-remove').addEventListener('click', () => { askToRemove(true); $('#play-remove-no').focus(); });
$('#play-remove-no').addEventListener('click', () => { askToRemove(false); $('#play-remove').focus(); });
$('#play-remove-yes').addEventListener('click', event => busy(event.currentTarget, removePlay, error => { $('#play-error').textContent = error.message; }));

$('#open-players').addEventListener('click', showPlayers);
$('#players-close').addEventListener('click', () => $('#players').close());
$('#player-back').addEventListener('click', showPlayers);
$('#player-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#player-save'), savePlayer, error => { $('#player-error').textContent = error.message; });
});
$('#merge-yes').addEventListener('click', event => busy(event.currentTarget, () => renamePlayer(openPlayer.name, twin, true), error => { $('#merge-error').textContent = error.message; }));
$('#merge-no').addEventListener('click', () => showPlayer(openPlayer));

$('#open-picker').addEventListener('click', openPicker);
$('#picker-close').addEventListener('click', () => $('#picker').close());
$('#picker-add').addEventListener('click', () => { addToTable(); $('#picker-game').focus(); });
$('#picker-game').addEventListener('keydown', event => { if (event.key === 'Enter' && addToTable()) event.preventDefault(); });
$('#picker-form').addEventListener('submit', event => { event.preventDefault(); rollForGame(); });
$('#picked-again').addEventListener('click', rollForGame);
$('#picked-back').addEventListener('click', () => { renderPicker(); showPart('#picker-form', '#picker-title'); });
$('#picked-play').addEventListener('click', () => { $('#picker').close(); startLog(picked); });

$('#open-invite').addEventListener('click', openInvite);
$('#invite-share').addEventListener('click', shareInvite);
$('#invite-copy').addEventListener('click', copyInvite);
$('#invite-close').addEventListener('click', () => $('#invite').close());

document.addEventListener('visibilitychange', catchUp);
window.addEventListener('online', catchUp);
setInterval(() => { if (group && drawnOn !== localDate()) render(); }, 60000); // Midnight passed with the page open.
window.addEventListener('popstate', route);
route();
