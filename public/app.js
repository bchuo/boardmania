const $ = selector => document.querySelector(selector);
const views = ['loading', 'home', 'oops', 'group'];
const RACE_SHORT = 5;
const NIGHTS_AT_A_TIME = 6;

let groupId = null;
let group = null;
let pieces = new Map(); // lower-case name -> the color and shape they play as
let positions = new Map(); // lower-case name -> last place on the track, so pieces can move from there
let wholeRace = false;
let nightsShown = NIGHTS_AT_A_TIME;
let draft = null;
let openPlay = null;
let openPlayer = null; // the player whose page is open
let openGame = ''; // the game whose page is open
let openTags = []; // the types picked for it so far
let addOpenTag = null; // adds a type that's still in the box
let newLook = null; // the color and shape they're choosing
let duel = []; // the two players being compared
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

// A menu option for a name. Without its own value, the browser would drop double spaces from it.
function choice(name) {
  const option = element('option', '', name);
  option.value = name;
  return option;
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

const COLOR_NAMES = ['Red', 'Blue', 'Green', 'Orange', 'Purple', 'Pink', 'Teal', 'Charcoal'];
const SHAPE_NAMES = ['Pawn', 'Tower', 'House', 'Hourglass', 'Meeple', 'Cat'];

function assignPieces() {
  const names = group.plays.flatMap(play => play.players);
  // Names just added to a game that's still being logged keep a piece each, too.
  if ($('#log').open) names.push(...draft.names);
  pieces = dealPieces([...new Set(names.map(same))], group.pieces ?? []); // An older server doesn't send any.
}

const lookOf = name => pieces.get(same(name)) || { color: 0, shape: 0 };

const piece = (name, crown = '') => drawPiece(lookOf(name), ([...name][0] || '').toUpperCase(), crown);

function drawPiece({ color, shape }, initial, crown = '') {
  const node = svg('svg', { class: `piece c${color}`, viewBox: '0 -16 40 70', 'aria-hidden': 'true' });
  const letter = svg('text', { x: 20, y: 43 });
  letter.textContent = initial;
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

// Is this the type of game they're looking at? Everything is, until they pick one.
const hasTag = ({ game }) => !$('#tag').value || isTagged(group, game, $('#tag').value);

function renderTagFilter() {
  const tags = tagsInUse(group);
  const chosen = tags.find(tag => same(tag) === same($('#tag').value)) || '';
  $('#tag').hidden = !tags.length;
  $('#tag').replaceChildren(...['', ...tags].map(tag => {
    const option = element('option', '', tag || 'every type');
    option.value = tag;
    return option;
  }));
  $('#tag').value = chosen;
}

// The games that count towards the race.
function playsInView() {
  const period = $('#period').value;
  const from = $('#period-from').value;
  const to = $('#period-to').value;
  const today = localDate();
  return group.plays.filter(hasTag).filter(({ date }) => {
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
  return { on: true, words: best === streaksOf(group.plays.filter(hasTag), name).best ? `${run}, a personal best` : run };
}

// A strip of the board with a piece on it.
function track(marker, dots) {
  const strip = element('span', 'track');
  strip.setAttribute('aria-hidden', 'true');
  for (let dot = 0; dot <= dots; dot++) {
    const mark = element('i');
    mark.style.setProperty('--at', dot / dots);
    strip.append(mark);
  }
  strip.append(marker);
  return strip;
}

function renderRace() {
  const plays = playsInView();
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
    const open = element('button');
    open.type = 'button';
    open.addEventListener('click', () => showPlayer(player.name));
    const label = element('span', 'lane-label');
    label.append(element('strong', '', player.name), element('span', '', `${count(player.wins, 'win')} in ${count(player.plays, 'game')}`));
    const marker = piece(player.name, player.wins && player.wins === most ? 'on' : '');
    marker.style.setProperty('--at', before);
    open.append(label);
    const streak = streakInWords(plays, player.name);
    if (streak) open.append(element('span', streak.on ? 'streak on' : 'streak', streak.words));
    open.append(track(marker, dots));
    lane.append(open);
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
  const tag = $('#tag').value;
  $('#nights-tag').hidden = !tag;
  $('#nights-tag').textContent = `${tag} only. Show all`;
  group.plays
    .filter(hasTag)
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
      if (play.note) words.append(element('small', 'note', `“${play.note}”`));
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
  $('#open-rivals').hidden = standings(group.plays).length < 2;
  document.title = `${group.name} · Boardmania`;
  renderTagFilter();
  renderRace();
  renderNights();
  if ($('#rivals').open) { // Someone may have a new name, or be gone.
    const inGrid = $('#rival-grid').contains(document.activeElement);
    showRivals();
    if (inGrid) $('#rivals-title').focus({ preventScroll: true }); // The square they were on was redrawn.
  }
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
  $('#tag').value = '';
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

// Saves something and shows the group as it is afterwards. The reply is the whole group.
async function saveToGroup(path, method, body) {
  const id = groupId;
  const before = group;
  const data = await request(`/api/groups/${encodeURIComponent(id)}/${path}`, method, body);
  if (groupId !== id) return;
  if (group === before) {
    group = data;
    render();
  } else await catchUp(); // Something else changed meanwhile, so this answer may be too old.
}

// ---------- What type of game it is ----------

const STARTER_TAGS = ['Strategy', 'Engine building', 'Party', 'Co-op', 'Cards', 'Dice'];

// Shows the types to pick from: the group's own, and a few ideas until it has some. `chosen` is changed as they tap.
function fillTagPicker(box, chosen) {
  const tags = new Map();
  for (const tag of [...chosen, ...tagsInUse(group), ...STARTER_TAGS]) if (!tags.has(same(tag))) tags.set(same(tag), tag);
  const known = Math.max(chosen.length + tagsInUse(group).length, STARTER_TAGS.length);
  const place = box.querySelector('.chips');
  const draw = shown => place.replaceChildren(...shown.map(tag => {
    const chip = element('button', '', tag);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', chosen.includes(tag));
    chip.addEventListener('click', () => {
      if (chosen.includes(tag)) chosen.splice(chosen.indexOf(tag), 1);
      else chosen.push(tag);
      chip.setAttribute('aria-pressed', chosen.includes(tag));
    });
    return chip;
  }));
  const shown = [...tags.values()].slice(0, known);
  const input = box.querySelector('input');
  const add = () => {
    const typed = input.value.split(',').map(tag => tag.trim().slice(0, 24).trim()).filter(Boolean);
    for (const name of typed) {
      const tag = shown.find(other => same(other) === same(name)) || name;
      if (!shown.includes(tag)) shown.push(tag);
      if (!chosen.includes(tag)) chosen.push(tag);
    }
    input.value = '';
    if (typed.length) draw(shown);
    return typed.length > 0;
  };
  input.value = '';
  input.onkeydown = event => { if (event.key === 'Enter' && add()) event.preventDefault(); };
  box.querySelector('.add-row button').onclick = () => { add(); input.focus(); };
  draw(shown);
  return add; // Call it before saving, for a type they typed but didn't add.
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
    tags: [], // the types picked for a game that has none yet
    fresh: true, // until they choose the players
    names: regulars(),
    playing: tonight(),
    winners: new Set(),
    ending: '', // or 'won', 'lost' or 'nobody', when it didn't come down to who won
    scores: new Map(), // lower-case name -> what they typed
    note: '',
    ordering: false, // whether they're adding 2nd, 3rd and so on
    places: new Map(), // lower-case name -> the place they picked
    placesBefore: [], // the order it was saved with
    byScores: false, // whether the order follows the scores, until they pick a place themselves
    unplaced: false, // whether someone lost 1st place and has no other yet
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
  const onlyTime = group.plays.filter(({ game }) => same(game) === same(play.game)).length === 1;
  const places = play.places ?? []; // An older server doesn't send any.
  const carried = onlyTime ? tagsOf(group, play.game) : []; // A corrected name keeps its types.
  draft = {
    editing: true,
    id: play.id,
    step: 1,
    game: play.game,
    tags: [...carried],
    carried,
    fresh: false,
    names: [...play.players, ...regulars().filter(name => !played.has(same(name)))],
    playing: played,
    winners: new Set(play.team ? [] : play.winners.map(same)),
    ending: play.team || (play.winners.length ? '' : 'nobody'),
    scores: new Map(play.scores.flatMap((score, index) => (score === null ? [] : [[same(play.players[index]), String(score)]]))),
    note: play.note ?? '',
    ordering: places.length > 0,
    places: new Map(places.map((place, index) => [same(play.players[index]), String(place)])),
    placesBefore: places.map((place, index) => [same(play.players[index]), String(place)]),
    byScores: places.length > 0 && places.join() === placesFromScores(play.players, play.winners, play.scores).join(),
    unplaced: false,
  };
  openLog(play.date);
}

function openLog(date) {
  assignPieces();
  release($('#log-next'));
  $('#log-form').reset();
  $('#date').value = date;
  showScores(draft.scores.size > 0);
  $('#note').value = draft.note;
  showNote(draft.note !== '');
  const games = recentGames();
  $('#game-label').textContent = games.length ? 'Something else' : 'Name of the game';
  $('#game-chips').replaceChildren(...games.map(gameChip));
  draft.addTag = fillTagPicker($('#log-tags'), draft.tags);
  $('#log').showModal();
  goToStep(1);
}

// A past game they can pick with one tap.
function gameChip(game) {
  const chip = element('button', '', game);
  chip.type = 'button';
  chip.addEventListener('click', () => {
    // Types they just picked still count if they were asked about this game, and still can see the question.
    const typed = $('#game').value.trim();
    const meant = [spelling(typed), ...matchingGames(group.plays, typed)].some(name => same(name) === same(game));
    const asked = same(game) === same(draft.game) || (meant && !$('#log-tags').hidden);
    if (asked && !tagsOf(group, game).length) {
      draft.addTag();
      if (draft.tags.length > 8) return logError('A game can have up to 8 types.');
    } else {
      draft.tags.length = 0;
      draft.addTag = fillTagPicker($('#log-tags'), draft.tags);
    }
    $('#game').value = '';
    draft.game = game;
    goToStep(2);
  });
  return chip;
}

// Offers past games that look like what's typed. Only asks for a type if the game has none yet.
function afterTyping() {
  const typed = $('#game').value.trim();
  const matches = matchingGames(group.plays, typed);
  const exact = matches.length === 1 && matches[0] === typed;
  $('#game-matches').hidden = !matches.length || exact;
  $('#game-matches .chips').replaceChildren(...matches.map(gameChip));
  $('#log-tags').hidden = !typed || tagsOf(group, spelling(typed)).length > 0;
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
    renderOrder();
  }));
  const endings = alone ? { lost: 'The game won', nobody: 'Just for fun' } : { won: 'We all won', lost: 'We all lost', nobody: 'Nobody won' };
  const endingTiles = Object.entries(endings).map(([ending, words]) => {
    const node = tile(words, null, draft.ending === ending, checked => {
      draft.winners.clear();
      draft.ending = checked ? ending : '';
      uncheck([...winnerTiles, ...endingTiles.filter(other => other !== node)]);
      renderOrder();
    });
    return node;
  });
  $('#winner-tiles').replaceChildren(...winnerTiles);
  $('#ending-tiles').replaceChildren(...endingTiles);
  $('#tie-hint').hidden = alone;
  renderOrder();
  $('#score-rows').replaceChildren(...players.map(name => {
    const label = element('label', '', name);
    const input = element('input');
    input.type = 'number';
    input.step = 'any';
    input.min = -1e9;
    input.max = 1e9;
    input.autocomplete = 'off';
    input.value = draft.scores.get(same(name)) ?? '';
    input.addEventListener('input', () => { logError(''); draft.scores.set(same(name), input.value); if (draft.byScores) renderOrder(); });
    label.append(input);
    return label;
  }));
}

// Everyone who didn't win, when somebody did.
const runnersUp = () => (draft.winners.size ? chosenPlayers().filter(name => !draft.winners.has(same(name))) : []);

// Asks where the others finished. With only one other player there's nothing to ask.
function renderOrder() {
  const others = runnersUp();
  const players = chosenPlayers();
  if (draft.byScores) { // Scores that don't explain who won, as while one is half typed, leave the order as it was.
    const found = placesFromScores(players, [...draft.winners], draftScores(players));
    draft.places = found.length ? new Map(found.map((place, index) => [same(players[index]), String(place)])) : new Map(draft.placesBefore);
  }
  // Someone who came 5th keeps that when two others are taken out. Saving closes the gaps.
  const last = Math.max(players.length, ...others.map(name => Number(draft.places.get(same(name))) || 0));
  $('#open-order').hidden = draft.ordering || others.length < 2;
  $('#order').hidden = !draft.ordering || others.length < 2;
  $('#order-rows').replaceChildren(...others.map(name => {
    const label = element('label', '', name);
    const select = element('select');
    for (let place = 1; place <= last; place++) { // The first option is for no place.
      const option = element('option', '', place === 1 ? '–' : ordinal(place));
      option.value = place === 1 ? '' : place;
      select.append(option);
    }
    select.value = draft.places.get(same(name)) ?? '';
    if (select.selectedIndex < 0) { // They were 1st until someone else was picked as the winner.
      select.value = '';
      draft.places.delete(same(name));
      draft.unplaced = true;
    }
    select.addEventListener('change', () => {
      logError('');
      draft.places.set(same(name), select.value);
      Object.assign(draft, { byScores: false, unplaced: false });
    });
    label.append(select);
    return label;
  }));
}

function startOrder() {
  Object.assign(draft, { ordering: true, byScores: true });
  renderOrder();
  $('#order legend').focus(); // Not a picker: iPhones open one that gets the focus.
}

// One score per player, or null for those without one.
const draftScores = players => players.map(name => (draft.scores.get(same(name)) ? Number(draft.scores.get(same(name))) : null));

// Everyone's place, [] for no order, or null if only some have a place.
function draftPlaces(players) {
  const others = runnersUp();
  if (!others.length) return players.length > 1 && draft.winners.size ? players.map(() => 1) : []; // Everyone tied, or nobody won.
  const picked = others.map(name => (others.length === 1 ? 2 : Number((draft.ordering && draft.places.get(same(name))) || 0)));
  if (picked.every(place => !place)) return [];
  if (picked.some(place => !place)) return null;
  return rankPlaces(players.map(name => (draft.winners.has(same(name)) ? 1 : picked[others.indexOf(name)])));
}

function uncheck(tiles) {
  for (const node of tiles) node.querySelector('input').checked = false;
}

function showScores(shown) {
  $('#open-scores').hidden = shown;
  $('#scores').hidden = !shown;
}

function showNote(shown) {
  $('#open-note').hidden = shown;
  $('#note-box').hidden = !shown;
}

function addPlayers() {
  // Cutting a long name can leave half an emoji at the end, which wouldn't be stored as it is.
  const typed = $('#new-player').value.split(',').map(name => name.trim().slice(0, 40).replace(/[\uD800-\uDBFF]$/, '').trim()).filter(Boolean);
  for (const name of typed) {
    if (!draft.names.some(known => same(known) === same(name))) draft.names.push(name);
    draft.playing.add(same(name));
  }
  $('#new-player').value = '';
  if (typed.length) { draft.fresh = false; logError(''); assignPieces(); renderPlayerTiles(); }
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
    if (typed && !$('#log-tags').hidden) {
      draft.addTag();
      if (draft.tags.length > 8) return logError('A game can have up to 8 types.');
    }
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
    const places = draftPlaces(players);
    if (!places) return logError('Give everyone a place, or set them all to –.');
    if (draft.unplaced && draft.ordering && !places.length && runnersUp().length) {
      draft.unplaced = false; // Only ask once.
      return logError('Who came next? Pick their places, or save again to leave the order out.');
    }
    const details = {
      game: draft.game,
      date: $('#date').value,
      players,
      winners: players.filter(name => draft.winners.has(same(name))),
      team: draft.ending === 'nobody' ? '' : draft.ending,
      scores: draftScores(players),
      places,
      note: $('#note').value.trim().slice(0, 500),
    };
    if (details.scores.every(value => value === null)) details.scores = []; // How the server keeps a game without scores.
    // Types that only came along with a corrected name are for a new name, not for a game the group already has.
    const leftAlone = saving.carried?.join() === saving.tags.join() && group.plays.some(({ game }) => same(game) === same(saving.game));
    const tags = saving.tags.length && !leftAlone && !tagsOf(group, saving.game).length ? { tags: saving.tags } : {};
    const stillOpen = () => draft === saving && $('#log').open; // They may have closed it, or started another game.
    let play;
    try {
      const plays = `/api/groups/${encodeURIComponent(id)}/plays`;
      play = saving.editing ? await request(`${plays}/${saving.id}`, 'PUT', { ...details, ...tags }) : await request(plays, 'POST', { id: saving.id, ...details, ...tags });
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
    if (tags.tags) group = { ...group, games: [...group.games.filter(({ name }) => name !== same(play.game)), { name: same(play.game), tags: tags.tags }] };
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
  const finish = play.players.map((name, index) => ({ name, index, place: placeOf(play, name) })).sort((a, b) => a.place - b.place); // Without an order they stay as logged.
  $('#play-players').replaceChildren(...finish.map(({ name, index, place }) => {
    const won = wonBy(play, name);
    const score = play.scores[index] ?? null;
    const item = element('li');
    const button = element('button');
    button.type = 'button';
    button.addEventListener('click', () => { $('#play').close(); showPlayer(name); });
    button.append(piece(name, won ? 'on' : ''), element('span', '', won ? `${name} won` : name));
    if (place > 1) button.append(element('em', '', ordinal(place)));
    if (score !== null) button.append(element('small', '', score.toLocaleString('en')));
    item.append(button);
    return item;
  }));
  $('#play-note').hidden = !play.note;
  $('#play-note').textContent = play.note;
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

// ---------- Games ----------

function showGames() {
  $('#game-list').replaceChildren(...gamesPlayed(group.plays).map(({ name, plays }) => {
    const item = element('li');
    const button = element('button');
    const words = element('strong', '', name);
    const tags = tagsOf(group, name);
    button.type = 'button';
    if (tags.length) words.append(element('small', '', tags.join(', ')));
    button.append(words, element('span', '', count(plays, 'play')));
    button.addEventListener('click', () => showGame(name));
    item.append(button);
    return item;
  }));
  showPart('#games-all', '#games-title');
}

function showGame(name) {
  const game = gamesPlayed(group.plays).find(entry => same(entry.name) === same(name));
  if (!game) return showGames(); // A friend removed the last time it was played.
  openGame = game.name;
  const tags = tagsOf(group, openGame);
  $('#game-title').textContent = openGame;
  $('#game-plays').textContent = `${count(game.plays, 'play')}. Last played: ${dayName(game.last)}.`;
  $('#game-tags').replaceChildren(...tags.map(tag => element('span', '', tag)));
  $('#game-retag').textContent = tags.length ? 'Change its types' : 'Say what type of game it is';
  showPart('#game-page', '#game-title');
}

function editTags() {
  openTags = [...tagsOf(group, openGame)];
  addOpenTag = fillTagPicker($('#game-tag-picker'), openTags);
  release($('#tag-save'));
  $('#tag-title').textContent = `What type of game is ${openGame}?`;
  $('#tag-error').textContent = '';
  showPart('#tag-form', '#tag-title');
}

async function saveTags() {
  addOpenTag();
  const game = openGame;
  const tags = openTags;
  await saveToGroup('tags', 'PUT', { game, tags });
  if (openTags === tags && $('#games').open && !$('#tag-form').hidden) showGame(game);
}

// ---------- Players ----------

function showPlayers() {
  $('#player-list').replaceChildren(...standings(group.plays).sort((a, b) => a.name.localeCompare(b.name)).map(player => {
    const item = element('li');
    const button = element('button');
    button.type = 'button';
    button.append(piece(player.name), element('strong', '', player.name), element('span', '', count(player.plays, 'game')));
    button.addEventListener('click', () => showPlayer(player.name));
    item.append(button);
    return item;
  }));
  showPart('#players-all', '#players-title');
}

function showPlayer(name) {
  const player = standings(group.plays).find(entry => same(entry.name) === same(name));
  if (!player) return showPlayers(); // A friend gave them another name.
  openPlayer = player;
  $('#player-piece').replaceChildren(piece(player.name));
  $('#player-name-title').textContent = player.name;
  // The race may be showing less, such as one month or one type of game.
  $('#player-wins').textContent = `${count(player.wins, 'win')} in ${count(player.plays, 'game')}, ${$('#tag').value ? 'all time and every type' : 'all time'}`;
  const { plays, average } = averagePlace(group.plays, player.name);
  $('#player-average').hidden = !plays;
  $('#player-average').textContent = `Average place ${average.toFixed(1)}, from ${count(plays, 'game')}`;
  renderWeb(player.name);
  const theirs = group.plays.filter(play => play.players.some(other => same(other) === same(player.name)));
  const games = gamesPlayed(theirs).filter(({ name: game }) => resultsIn(group.plays, player.name, game).length);
  $('#progress').hidden = !games.length;
  $('#progress-game').replaceChildren(...games.map(({ name: game }) => choice(game)));
  if (games.length) renderProgress();
  showPart('#player-page', '#player-name-title');
}

const WEB_SPOKES = 8;

// The spider web: one spoke per type of game, and the further out, the more often they win it.
function renderWeb(name) {
  const all = winsByTag(group, name);
  const types = all.slice(0, WEB_SPOKES).sort((a, b) => a.tag.localeCompare(b.tag));
  $('#web-title').hidden = !types.length;
  if (!types.length) {
    $('#web').replaceChildren(element('p', 'web-hint', `Say what type each game is, under Games, to see what ${name} is good at.`));
  } else if (types.length < 3) { // Too few for a web, so each type gets a strip of the board.
    $('#web').replaceChildren(...types.map(({ tag, plays, wins }) => {
      const row = element('div', 'type-row');
      const label = element('span', 'lane-label');
      const marker = piece(name);
      marker.style.setProperty('--at', wins / plays);
      label.append(element('strong', '', tag), element('span', '', `won ${wins} of ${plays}`));
      row.append(label, track(marker, 4));
      return row;
    }));
  } else {
    $('#web').replaceChildren(web(types, name));
    if (all.length > WEB_SPOKES) $('#web').append(element('p', 'web-hint', `These are the ${WEB_SPOKES} types ${name} plays most.`));
  }
}

function web(types, name) {
  const words = types.map(({ tag, plays, wins }) => `${tag}: won ${wins} of ${plays}`).join(', ');
  const chart = svg('svg', { class: `web c${lookOf(name).color}`, viewBox: '0 0 340 270', role: 'img', 'aria-label': words });
  const at = (index, distance) => {
    const angle = (index / types.length) * 2 * Math.PI - Math.PI / 2;
    return [170 + Math.cos(angle) * distance, 135 + Math.sin(angle) * distance];
  };
  const outline = distance => types.map((type, index) => at(index, distance(type)).map(value => value.toFixed(1)).join()).join(' ');
  const RADIUS = 82;
  const reach = ({ plays, wins }) => (wins / plays) * RADIUS;
  for (const ring of [1, 2, 3, 4]) chart.append(svg('polygon', { class: 'web-ring', points: outline(() => (RADIUS * ring) / 4) }));
  types.forEach((type, index) => {
    const [x2, y2] = at(index, RADIUS);
    chart.append(svg('line', { class: 'web-ring', x1: 170, y1: 135, x2, y2 }));
  });
  chart.append(svg('polygon', { class: 'web-shape', points: outline(reach) }));
  let bottom = 0; // A web with three spokes is shorter than a round one.
  types.forEach((type, index) => {
    const [cx, cy] = at(index, reach(type));
    const [x, y] = at(index, RADIUS + 12);
    const side = Math.abs(x - 170) < 12 ? 'middle' : x > 170 ? 'start' : 'end';
    const lines = [...tagLines(type.tag), `${type.wins} of ${type.plays}`];
    const label = svg('text', { 'text-anchor': side });
    // Labels above the web end where it starts, those below start where it ends, and the rest sit level.
    const top = y - ((lines.length - 1) * 15) * (0.5 - (y - 135) / (2 * RADIUS + 24)) + 4;
    lines.forEach((line, row) => {
      const part = svg('tspan', { x, y: top + row * 15, class: row === lines.length - 1 ? 'web-count' : '' });
      part.textContent = line;
      label.append(part);
    });
    chart.append(svg('circle', { class: 'web-dot', cx, cy, r: 5 }), label);
    bottom = Math.max(bottom, top + (lines.length - 1) * 15 + 6);
  });
  chart.setAttribute('viewBox', `0 0 340 ${Math.ceil(bottom)}`);
  return chart;
}

const LABEL_WIDTH = 92; // What fits beside the web, on the narrowest phone too.
const ruler = document.createElement('canvas').getContext('2d');

// How wide a chart label is.
function widthOf(words) {
  ruler.font = '800 14px Nunito, system-ui, sans-serif'; // As in .web text.
  return ruler.measureText(words).width;
}

// Splits a long type over two lines, and shortens it if that's still too long to fit beside the web.
function tagLines(tag) {
  const lines = [''];
  for (const word of tag.split(/\s+/)) {
    if (lines.at(-1) && `${lines.at(-1)} ${word}`.length > 10 && lines.length < 2) lines.push(word);
    else lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
  }
  const fits = line => widthOf(line) <= LABEL_WIDTH;
  return lines.map(line => {
    if (fits(line)) return line;
    const letters = [...line];
    while (letters.length > 1 && !fits(`${letters.join('')}…`)) letters.pop();
    return `${letters.join('').trim()}…`;
  });
}

const PROGRESS_PLAYS = 12;

// A line through their latest results in one game. Up is always better on the place graph.
function renderProgress() {
  const { name } = openPlayer;
  const game = $('#progress-game').value;
  const results = resultsIn(group.plays, name, game);
  if (!results.length) return showPlayer(name); // A friend removed the game or renamed them since the menu was made.
  const kinds = ['place', 'score'].filter(kind => results.some(result => result[kind] !== null));
  const by = $('#progress-by');
  by.hidden = kinds.length < 2;
  if (!kinds.includes(by.value)) [by.value] = kinds;
  const kind = by.value;
  const shown = results.filter(result => result[kind] !== null).slice(-PROGRESS_PLAYS);
  const tell = result => {
    const parts = [result.place && `${ordinal(result.place)} of ${result.players}`, result.score !== null && count(result.score, 'point')];
    $('#progress-note').textContent = `${dayName(result.date)}: ${parts.filter(Boolean).join(', ')}.${shown.length === 1 ? ' Play it again to start a line.' : ''}`;
  };
  $('#progress-chart').replaceChildren(progressChart(shown, kind, `c${lookOf(name).color}`, tell));
}

function progressChart(results, kind, colour, tell) {
  const [right, top, bottom] = [326, 16, 134];
  const words = value => (kind === 'place' ? ordinal(value) : value.toLocaleString('en'));
  const values = results.map(result => result[kind]);
  let [best, worst] = kind === 'place' ? [1, Math.max(...results.map(({ players }) => players))] : [Math.max(...values), Math.min(...values)];
  if (best === worst) [best, worst] = [best + 1, worst - 1];
  const lines = kind === 'place' && worst <= 6 ? Array.from({ length: worst }, (_, index) => index + 1) : [...new Set([best, Math.round((best + worst) / 2), worst])].filter(value => value >= Math.min(best, worst) && value <= Math.max(best, worst));
  const left = Math.max(48, ...lines.map(value => Math.ceil(widthOf(words(value))) + 12)); // Room for the longest label.
  const x = index => (results.length === 1 ? (left + right) / 2 : left + 12 + (index / (results.length - 1)) * (right - left - 24));
  const y = value => top + ((best - value) / (best - worst)) * (bottom - top);
  const chart = svg('svg', { class: `progress ${colour}`, viewBox: '0 0 340 166', role: 'img', 'aria-label': results.map(result => `${dayName(result.date)}: ${words(result[kind])}`).join(', ') });
  const write = (at, words, anchor, className = '') => {
    const label = svg('text', { ...at, 'text-anchor': anchor, class: className });
    label.textContent = words;
    chart.append(label);
  };
  for (const value of lines) {
    chart.append(svg('line', { class: 'web-ring', x1: left, x2: right, y1: y(value), y2: y(value) }));
    write({ x: left - 8, y: y(value) + 5 }, words(value), 'end', 'web-count');
  }
  chart.append(svg('polyline', { class: 'progress-line', points: results.map((result, index) => `${x(index)},${y(result[kind])}`).join(' ') }));
  const dots = results.map((result, index) => svg('circle', { class: 'web-dot', cx: x(index), cy: y(result[kind]), r: 6 }));
  chart.append(...dots);
  let at = results.length - 1; // The one that's picked.
  const pick = chosen => {
    at = chosen;
    dots.forEach((dot, index) => dot.setAttribute('r', index === chosen ? 9 : 6));
    tell(results[chosen]);
    if (results.length > 1) for (const [name, value] of [['now', chosen + 1], ['text', $('#progress-note').textContent]]) chart.setAttribute(`aria-value${name}`, value);
  };
  // Dots are small, so the whole column above and below one answers for it.
  const width = results.length === 1 ? right - left : (right - left - 24) / (results.length - 1);
  results.forEach((result, index) => {
    const column = svg('rect', { class: 'progress-hit', x: x(index) - width / 2, y: 0, width, height: 166 });
    for (const event of ['pointerenter', 'click']) column.addEventListener(event, () => pick(index));
    chart.append(column);
  });
  if (results.length > 1) { // The arrow keys step through the results.
    for (const [name, value] of Object.entries({ role: 'slider', tabindex: 0, 'aria-label': 'Results, oldest first', 'aria-valuemin': 1, 'aria-valuemax': results.length })) chart.setAttribute(name, value);
    chart.addEventListener('keydown', event => {
      const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: results.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      if (results[to]) pick(to);
    });
  }
  pick(at);
  const day = date => new Date(`${date}T00:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric' });
  if (results.length === 1) write({ x: x(0), y: 162 }, day(results[0].date), 'middle', 'web-count');
  else {
    write({ x: left, y: 162 }, day(results[0].date), 'start', 'web-count');
    write({ x: right, y: 162 }, day(results.at(-1).date), 'end', 'web-count');
  }
  return chart;
}

// ---------- Choosing a piece ----------

function choosePiece() {
  newLook = { ...lookOf(openPlayer.name) };
  release($('#piece-save'));
  $('#piece-title').textContent = `${openPlayer.name}’s piece`;
  const choices = (box, kind, names, draw) => box.replaceChildren(...names.map((name, value) => {
    const label = element('label', 'piece-choice');
    const input = element('input');
    input.type = 'radio';
    input.name = kind;
    input.checked = newLook[kind] === value;
    input.setAttribute('aria-label', name);
    input.addEventListener('change', () => { newLook[kind] = value; previewPiece(); });
    label.append(input, draw(value));
    return label;
  }));
  choices($('#piece-shapes'), 'shape', SHAPE_NAMES, shape => drawPiece({ color: 0, shape }, ''));
  choices($('#piece-colors'), 'color', COLOR_NAMES, color => element('span', `swatch c${color}`));
  previewPiece();
  showPart('#piece-form', '#piece-title');
}

function previewPiece() {
  $('#piece-preview').replaceChildren(drawPiece(newLook, [...openPlayer.name][0].toUpperCase()));
  $('#piece-shapes').className = `piece-choices c${newLook.color}`;
  // Pieces have to stay easy to tell apart, so nobody can take one that's in use.
  const owner = standings(group.plays).find(({ name }) => same(name) !== same(openPlayer.name) && lookOf(name).color === newLook.color && lookOf(name).shape === newLook.shape);
  $('#piece-error').textContent = owner ? `${owner.name} has that one. Try another color or shape.` : '';
  $('#piece-save').hidden = Boolean(owner);
}

async function savePiece() {
  const { name } = openPlayer;
  try {
    await saveToGroup('piece', 'PUT', { name, ...newLook });
  } catch (error) {
    if (await catchUp() && !$('#piece-form').hidden) previewPiece(); // Show what a friend just changed.
    if ($('#players').open && !$('#piece-form').hidden) $('#piece-title').focus();
    throw error;
  }
  if (openPlayer.name === name && $('#players').open && !$('#piece-form').hidden) showPlayer(name);
}

// ---------- Changing a name ----------

function editPlayer() {
  const player = openPlayer;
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
  if (to === name) return showPlayer(name);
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
  if (stillOpen()) showPlayer(to);
  toast(merge ? `${from} is now part of ${to}.` : `${from} is now ${to}.`);
}

// ---------- Rivals ----------

// Says which games count, such as "This year, Party games".
function viewInWords() {
  const from = $('#period-from').value;
  const to = $('#period-to').value;
  const dates = [from && `from ${dayName(from)}`, to && `up to ${dayName(to)}`].filter(Boolean).join(' ');
  const when = ($('#period').value === 'custom' && dates) || ($('#period').value === 'custom' ? 'all time' : $('#period').selectedOptions[0].textContent);
  return `${when[0].toUpperCase()}${when.slice(1)}${$('#tag').value ? `, ${$('#tag').value} games` : ''}`;
}

function showRivals() {
  const plays = playsInView();
  const names = standings(plays).map(({ name }) => name);
  const enough = names.length > 1;
  // When it's already open, stay with the two they were looking at.
  const kept = $('#rivals').open && duel.map(name => names.find(other => same(other) === same(name)));
  const pair = kept && kept.length && kept.every(Boolean) ? kept : biggestRivalry(plays)?.names || names;
  $('#rivals-period').textContent = enough ? viewInWords() : `${viewInWords()}: not enough games to compare anyone.`;
  for (const part of ['.duel', '#duel-words', '.grid-head', '.grid-scroll', '#grid-hint']) $(`#rivals ${part}`).hidden = !enough;
  if (enough) {
    [0, 1].forEach(side => {
      $(`#duel-${side}`).replaceChildren(...names.map(choice));
      $(`#duel-${side}`).value = pair[side];
    });
    renderRivals();
  }
  if (!$('#rivals').open) $('#rivals').showModal();
}

function renderRivals() {
  const plays = playsInView();
  const by = $('#rivals-by').value;
  duel = [$('#duel-0').value, $('#duel-1').value];
  const [a, b] = duel;
  const { together, wins, last } = headToHead(plays, a, b, by);
  $('#duel-piece-0').replaceChildren(piece(a, wins[0] > wins[1] ? 'on' : ''));
  $('#duel-piece-1').replaceChildren(piece(b, wins[1] > wins[0] ? 'on' : ''));
  $('#duel-score').textContent = wins.join(' – ');
  $('#duel-words').textContent = last
    ? `${count(together, 'game')} together. Last time was ${last.game}, ${dayName(last.date).replace(/^(Today|Yesterday)$/, day => day.toLowerCase())}: ${summary(last)}.`
    : `${a} and ${b} haven’t played together.`;

  const names = standings(plays).map(({ name }) => name);
  const head = element('tr');
  head.append(element('td'), ...names.map(name => {
    const cell = element('th');
    cell.scope = 'col';
    cell.setAttribute('aria-label', name);
    cell.append(piece(name));
    return cell;
  }));
  const met = new Map(); // Each pair is worked out once and read both ways.
  names.forEach((row, index) => names.slice(index + 1).forEach(column => {
    const { together: games, wins: [won, lost] } = headToHead(plays, row, column, by);
    if (games) met.set(row, new Map(met.get(row)).set(column, [won, lost])).set(column, new Map(met.get(column)).set(row, [lost, won]));
  }));
  $('#rival-grid').replaceChildren(head, ...names.map(row => {
    const line = element('tr');
    const label = element('th', '', row);
    label.scope = 'row';
    line.append(label, ...names.map(column => {
      const cell = element('td');
      const result = met.get(row)?.get(column);
      if (!result) return cell;
      const [won, lost] = result;
      const button = element('button', won > lost ? 'ahead' : '', `${won}–${lost}`);
      button.type = 'button';
      button.setAttribute('aria-label', `${row} ${won}, ${column} ${lost}`);
      button.setAttribute('aria-pressed', row === a && column === b);
      button.addEventListener('click', () => {
        $('#duel-0').value = row;
        $('#duel-1').value = column;
        renderRivals();
        $('#rivals').scrollTop = 0;
        $('#rivals-title').focus(); // Not a picker: iPhones open one that gets the focus.
      });
      cell.append(button);
      return cell;
    }));
    return line;
  }));
  $('#grid-hint').textContent = by === 'place' ? 'Read across. It counts who finished higher, in games with a finishing order or where one of them won.' : 'Read across. It counts games one of them won and the other didn’t.';
}

// Picking the same person on both sides swaps them.
function pickRival(side) {
  const other = $(`#duel-${1 - side}`);
  if (other.value === $(`#duel-${side}`).value) other.value = duel[side];
  renderRivals();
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
$('#tag').addEventListener('change', () => { renderRace(); renderNights(); });
$('#nights-tag').addEventListener('click', () => { $('#tag').value = ''; renderRace(); renderNights(); $('#nights button')?.focus({ preventScroll: true }); });
$('#race-more').addEventListener('click', () => { wholeRace = !wholeRace; renderRace(); });
$('#nights-more').addEventListener('click', () => { nightsShown += NIGHTS_AT_A_TIME * 2; renderNights(); });

$('#open-log').addEventListener('click', () => startLog());
$('#log-back').addEventListener('click', () => goToStep(draft.step - 1));
$('#open-order').addEventListener('click', startOrder);
$('#open-scores').addEventListener('click', () => { showScores(true); $('#score-rows input').focus(); });
$('#open-note').addEventListener('click', () => { showNote(true); $('#note').focus(); });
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

$('#play-title').addEventListener('click', () => { $('#play').close(); showGame(openPlay.game); });

$('#open-games').addEventListener('click', showGames);
$('#games-close').addEventListener('click', () => $('#games').close());
$('#game-back').addEventListener('click', showGames);
$('#game-retag').addEventListener('click', editTags);
$('#tag-back').addEventListener('click', () => showGame(openGame));
$('#tag-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#tag-save'), saveTags, error => { $('#tag-error').textContent = error.message; });
});

$('#open-players').addEventListener('click', showPlayers);
$('#players-close').addEventListener('click', () => $('#players').close());
$('#player-close').addEventListener('click', () => $('#players').close());
$('#players').addEventListener('close', () => {
  // A new name redraws the race, so the button that opened this may be gone. Then go to the new one.
  const at = document.activeElement;
  if (!group || (at !== document.body && !$('#players').contains(at))) return;
  const lane = [...$('#race').querySelectorAll('.lane button')].find(button => button.querySelector('strong').textContent === openPlayer?.name);
  (lane || $('#open-players')).focus({ preventScroll: true });
});
$('#progress-game').addEventListener('change', renderProgress);
$('#progress-by').addEventListener('change', renderProgress);
for (const button of ['#player-piece', '#player-repiece']) $(button).addEventListener('click', choosePiece);
$('#piece-back').addEventListener('click', () => showPlayer(openPlayer.name));
$('#piece-form').addEventListener('submit', event => {
  event.preventDefault();
  if ($('#piece-save').hidden) return; // Enter still submits when the button is gone.
  busy($('#piece-save'), savePiece, error => { $('#piece-error').textContent = error.message; });
});
$('#player-edit').addEventListener('click', editPlayer);
$('#player-others').addEventListener('click', showPlayers);
$('#player-back').addEventListener('click', () => showPlayer(openPlayer.name));
$('#player-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#player-save'), savePlayer, error => { $('#player-error').textContent = error.message; });
});
$('#merge-yes').addEventListener('click', event => busy(event.currentTarget, () => renamePlayer(openPlayer.name, twin, true), error => { $('#merge-error').textContent = error.message; }));
$('#merge-no').addEventListener('click', editPlayer);

$('#open-rivals').addEventListener('click', showRivals);
$('#rivals-close').addEventListener('click', () => $('#rivals').close());
$('#rivals-by').addEventListener('change', renderRivals);
for (const side of [0, 1]) $(`#duel-${side}`).addEventListener('change', () => pickRival(side));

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
