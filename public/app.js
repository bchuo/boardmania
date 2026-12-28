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
let periodShown = 'all'; // what the race is counting from
let draft = null;
let openPlay = null;
const unsavedNotes = new Map(); // game id -> what they were writing about it when they closed it, and the note it started from
let openPlayer = null; // the player whose page is open
let openGame = ''; // the game whose page is open
let savingStars = false; // whether a rating is on its way
let gameForm = null; // what's picked so far on the form for a game, a new one or one they're editing
let newLook = null; // the color and shape they're choosing
let wontSay = false; // they closed the question about who they are
let iAm = { me: '', guest: '' }; // who this phone belongs to, if the browser won't keep it
let duel = []; // the two players being compared
let onTable = []; // the games to choose from
let knownGames = null; // the games on the list when that was saved, each with one time it was played
let here = []; // who's at the table tonight, in lower case
let broughtBy = []; // whose games were ticked for them so far
let picked = ''; // the one the die chose
let ballot = { vote: '', marks: [], again: false }; // what they've picked in the vote so far, and whether they're changing it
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

const randomId = bytes => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('');

function dayName(day) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === localDate()) return 'Today';
  if (day === localDate(yesterday)) return 'Yesterday';
  const year = day.slice(0, 4) === localDate().slice(0, 4) ? {} : { year: 'numeric' };
  return new Date(`${day}T00:00:00`).toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric', ...year });
}

// The same, for the middle of a sentence.
const onDay = day => dayName(day).replace(/^(Today|Yesterday)$/, word => word.toLowerCase());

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
  // Long enough to read out loud.
  toastTimer = setTimeout(() => box.classList.remove('on'), Math.max(3500, 2000 + message.length * 80));
}

async function request(url, method = 'GET', body) {
  let response;
  let data;
  try {
    const photo = body instanceof Blob;
    response = await fetch(url, { method, headers: { 'Content-Type': photo ? 'image/jpeg' : 'application/json', ...phoneHeader(url) }, body: photo ? body : body && JSON.stringify(body) });
    data = await response.json();
  } catch {
    throw new Error('Can’t reach Boardmania. Check your connection and try again.');
  }
  if (data.noGroup) {
    // If this phone replaced the link, move the page to the new one. They send it again themselves.
    const [, old] = url.match(/groups\/([a-f0-9]{48})/) || [];
    const next = nextLink(old);
    if (next) {
      if (groupId === old && group) movePage(next);
      data.error = 'This group has a new link now. Please try again.';
    }
  }
  if (!response.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: response.status, noGroup: data.noGroup });
  return data;
}

// Once a dialog's title has scrolled away, its X gets a strip behind it.
document.addEventListener('scroll', ({ target }) => {
  if (target.matches?.('dialog')) target.classList.toggle('scrolled', target.scrollTop > 42);
}, true);
document.addEventListener('close', ({ target }) => target.classList.remove('scrolled'), true);

// Dialogs with several screens show one at a time. Opens the dialog if it isn't yet.
function showPart(part, heading) {
  const dialog = $(part).closest('dialog');
  arrive(dialog, part, heading);
  for (const node of dialog.children) if (node !== $('#toast') && !node.matches('.corner')) node.hidden = node !== $(part);
  dialog.setAttribute('aria-labelledby', heading.slice(1));
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $(heading).focus();
  asSaved.set(dialog, filledIn(dialog));
}

// ---------- Going back ----------

let path = []; // the screens they came through, the one they're on last

function arrive(dialog, part, heading) {
  const at = path.findIndex(screen => screen.part === part);
  if (at >= 0) path.length = at; // Back on a screen they came through.
  // Nothing comes before a list or a vote, except on the way to changing your own vote.
  if (['#players-all', '#games-all', '#vote-wait', '#vote-result'].includes(part) || (part === '#vote-form' && !ballot.again)) path = [];
  path.push({ part, heading });
  nameX(dialog);
}

const nameX = (dialog, inside = path.length > 1) => dialog.querySelector('.close').setAttribute('aria-label', inside ? 'Back' : 'Close');

document.addEventListener('close', () => { if (!$('dialog[open]')) path = []; }, true);

// Draws a screen again on the way back to it, because something on it may have changed. The others just show again.
const redraw = {
  '#play': () => {
    const play = group?.plays.find(({ id }) => id === openPlay.id);
    if (play) showPlay(play); // Unless a friend removed it.
  },
  '#players-all': () => showPlayers(),
  '#player-page': () => showPlayer(openPlayer.name),
  '#player-form': () => backToEdit(),
  '#games-all': () => showGames(),
  '#game-page': () => showGame(openGame),
  '#here-form': () => askWhosHere(),
  '#picker-form': () => showGamesToPick(),
  '#vote-wait': () => { ballot.again = false; showVote(); },
  '#vote-result': () => showVote(),
};

// Back to the screen underneath: the step before in this pop-up, the pop-up it came from, or the page.
function goBack(dialog) {
  const saving = isSaving(dialog);
  if (dialog.id === 'play' && !$('#play-note-form').hidden && !saving) { // What they wrote is kept.
    showPlayNote();
    return $('#play-note-edit').focus();
  }
  const before = dialog.id === 'log' ? draft.editing && !saving && { part: '#play' } : dialog.matches('#me, #leave, #photo') ? null : path.at(-2);
  if (!before || $(before.part).closest('dialog') !== dialog) dialog.close();
  if (before) (redraw[before.part] || (() => showPart(before.part, before.heading)))();
}

// Getting photos ready keeps the button busy too, but nothing is on its way yet.
const isSaving = dialog => !(dialog.id === 'log' && draft.shrinking) && [...running.keys()].some(button => dialog.contains(button));


const asSaved = new WeakMap(); // pop-up -> what its form had in it when it opened

// Everything in the form on screen that only counts once it's saved, to tell whether they changed anything.
function filledIn(dialog) {
  if (dialog.id === 'log') {
    const { game, tags, fresh, playing, winners, ending, joint, scores, scoring } = draft;
    return JSON.stringify([$('#game').value.trim() || game, tags, fresh ? [] : [...playing].sort(), [...winners].sort(), ending, joint, scoring,
      [...scores].filter(([, score]) => score).sort(), $('#log-tag').value, $('#new-player').value, $('#note').value, $('#date').value, draft.photos.map(({ id }) => id)]);
  }
  const boxes = [...dialog.querySelectorAll('form :is(input, textarea, [aria-pressed]):not([data-kept] *)')].filter(node => node.offsetParent);
  return JSON.stringify(boxes.map(node => {
    if (node.matches('[aria-pressed]')) return node.textContent + node.getAttribute('aria-pressed');
    return node.matches('[type=radio], [type=checkbox]') ? node.checked : node.value;
  }));
}

function unsaved(dialog) {
  const nameTyped = dialog.id === 'players' && !$('#piece-form').hidden && $('#player-name').value !== openPlayer.name; // It waits behind the piece.
  return nameTyped || filledIn(dialog) !== (asSaved.get(dialog) ?? '[]');
}

// The X, a tap outside and Escape all go back, but ask first if that would lose something.
function leave(dialog) {
  if (isSaving(dialog) || !unsaved(dialog)) return goBack(dialog);
  $('#leave-yes').onclick = () => { $('#leave').close(); goBack(dialog); };
  $('#leave').showModal();
  $('#leave-title').focus();
}

// Both ends of the tap have to be outside, so selecting text past the edge doesn't count.
for (const dialog of document.querySelectorAll('dialog')) {
  let outside = false;
  dialog.addEventListener('pointerdown', ({ target, clientX, clientY }) => {
    const box = dialog.getBoundingClientRect();
    outside = target === dialog && (clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom);
  });
  dialog.addEventListener('click', ({ target }) => {
    // While something is being saved, only the X leaves it.
    if (outside && target === dialog && !(isSaving(dialog) && unsaved(dialog))) leave(dialog);
    outside = false;
  });
  dialog.addEventListener('cancel', event => {
    if (event.target !== dialog) return;
    event.preventDefault();
    leave(dialog);
  });
  dialog.querySelector('.close')?.addEventListener('click', () => leave(dialog));
}

// The keyboard covers the bottom of the screen without telling the page, so pop-ups move up out of its way.
const keyboardUp = () => Math.abs(visualViewport.scale - 1) < .01 && document.documentElement.clientHeight - visualViewport.height > 120;

function fitKeyboard() {
  const box = document.activeElement;
  const dialog = keyboardUp() && box.matches('input, textarea') ? box.closest('dialog[open]') : null;
  for (const other of document.querySelectorAll('dialog.typing')) if (other !== dialog) other.classList.remove('typing');
  if (!dialog) return;
  dialog.style.setProperty('--seen-top', `${visualViewport.offsetTop}px`);
  dialog.style.setProperty('--seen-height', `${visualViewport.height}px`);
  if (dialog.matches('.typing')) return;
  dialog.classList.add('typing');
  showTyping();
}

// Scrolls to the box they're typing in.
function showTyping() {
  const at = document.activeElement;
  const dialog = at.closest('dialog.typing');
  if (!dialog) return;
  const box = at.getBoundingClientRect();
  if (dialog.id === 'log') { // Mid-screen, so the boxes before and after it show too.
    const seen = $('#log-page').getBoundingClientRect();
    $('#log-page').scrollTop += box.top + box.height / 2 - seen.top - seen.height / 2;
    return;
  }
  // Down to the button that saves it, as long as the box and its label stay clear of the X.
  const seen = dialog.getBoundingClientRect();
  const bar = at.closest('form')?.querySelector('.save-bar'); // Always in sight, so only the box has to clear it.
  const end = bar ? box.bottom + bar.offsetHeight + 16 : (at.closest('form') || at).getBoundingClientRect().bottom + 16;
  dialog.scrollTop += Math.min(Math.max(end - seen.bottom, 0), box.top - seen.top - 98);
}

// iPhones scroll the page behind a dialog to make room for the keyboard. This puts it back afterwards.
let pageTop = 0;

function toTop() {
  pageTop = 0;
  scrollTo(0, 0);
}

function putPageBack() {
  if ($('dialog[open]') || !matchMedia('(hover: none)').matches) return;
  const top = pageTop;
  scrollTo(0, top);
  if (keyboardUp()) visualViewport.addEventListener('resize', () => scrollTo(0, top), { once: true });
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

// Shows what went wrong next to the button, or over the page if they've closed the pop-up since.
const problemIn = place => error => {
  $(place).textContent = error.message;
  if (!$(place).offsetParent) toast(error.message);
};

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

const remember = () => saveMyGroups([{ id: groupId, name: group.name, watching: watching() }, ...myGroups().filter(entry => entry.id !== groupId)]);
const forget = id => saveMyGroups(myGroups().filter(entry => entry.id !== id));

// Whether this link can only look. An older server doesn't say, and with that every link can edit.
const watching = () => group.canEdit === false;

// ---------- Who is holding this phone ----------

// The name they picked as a player ('me'), or typed as someone else ('guest').
function savedName(kind) {
  try { return localStorage.getItem(`boardmania.${kind}.${groupId}`) || iAm[kind]; } catch { return iAm[kind]; } // Private browsing: they'll be asked again next time.
}

const playerCalled = name => playersOf(group).find(player => same(player.name) === same(name))?.name || '';

// The player this phone belongs to in this group, or '' if they haven't said or go by another name now.
const whoAmI = () => playerCalled(savedName('me'));

// The name to put on a game they log or change. It can be someone who never plays, so it's kept apart from the players.
function signature() {
  const me = savedName('me');
  // They may be new, in the game they're logging right now.
  const isNew = () => $('#log').open && draft.names.find(name => same(name) === same(me));
  return whoAmI() || isNew() || savedName('guest');
}

function rememberMe(name, guest = false) {
  iAm = { me: guest ? '' : name, guest: guest ? name : '' };
  try {
    localStorage.setItem(`boardmania.${guest ? 'guest' : 'me'}.${groupId}`, name);
    localStorage.removeItem(`boardmania.${guest ? 'me' : 'guest'}.${groupId}`);
  } catch { /* It still counts until they close the page. */ }
}

// Someone who typed their name and plays now is a player like the others, so a new name reaches them too.
function welcomeGuest() {
  const player = playerCalled(savedName('guest'));
  if (player) rememberMe(player);
}

// Asks who they are, then carries on with the answer, '' if they'd rather not say, or null if they went back.
// `names` are the players to pick from. `guests` lets them type a name that isn't there.
function askWhoIAm(then, names = regulars(), guests = false) {
  let answer = null;
  const choose = (name, guest) => {
    answer = name;
    rememberMe(name, guest);
    $('#me').close();
  };
  $('#me-chips').replaceChildren(...names.map(name => {
    const chip = element('button', '', name);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', same(name) === same(signature()));
    chip.addEventListener('click', () => choose(name, false));
    return chip;
  }));
  $('#me-form').hidden = !guests;
  $('#me-name').value = '';
  $('#me-form').onsubmit = event => {
    event.preventDefault();
    const typed = $('#me-name').value.trim();
    const known = names.find(name => same(name) === same(typed));
    if (typed) choose(known || typed, !known);
  };
  $('#me-close').onclick = () => { answer = ''; $('#me').close(); };
  $('#me').onclose = () => then(answer);
  $('#me').showModal();
  asSaved.set($('#me'), filledIn($('#me')));
}

// Asks once who is logging. If they'd rather not say, it isn't asked again until the page is reloaded.
async function sign(names) {
  if (signature() || wontSay) return signature();
  const name = await new Promise(resolve => { askWhoIAm(resolve, names, true); });
  wontSay = name === '';
  return name;
}

// A secret for each group, so the server knows which votes came from this phone.
const phoneKeys = new Map(); // for when the browser won't keep it

function phoneHeader(url) {
  const [, id] = url.match(/groups\/([a-f0-9]{48})/) || [];
  if (!id) return {};
  let key = phoneKeys.get(id);
  try { key = localStorage.getItem(`boardmania.phone.${id}`) || key; } catch { /* Private browsing: it counts until they close the page. */ }
  if (!key) {
    key = randomId(12);
    phoneKeys.set(id, key);
    try { localStorage.setItem(`boardmania.phone.${id}`, key); } catch { /* The same. */ }
  }
  return { 'X-Phone': key };
}

// ---------- Playing pieces ----------

const COLOR_NAMES = ['Red', 'Blue', 'Green', 'Orange', 'Purple', 'Pink', 'Teal', 'Charcoal'];
const SHAPE_NAMES = ['Pawn', 'Tower', 'House', 'Hourglass', 'Meeple', 'Cat'];

function assignPieces() {
  const names = group.plays.flatMap(play => play.players);
  names.push(...playersOf(group).filter(({ plays }) => !plays).map(({ name }) => name));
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

// Is this what they're looking at? Everything is, until they pick a type or a game.
const inFilter = ({ game }) => (!$('#tag').value || isTagged(group, game, $('#tag').value)) && (!$('#game-filter').value || same(game) === same($('#game-filter').value));

// Says what they picked, or nothing. A game says more than its type.
const filterInWords = () => $('#game-filter').value || $('#tag').value;

// Keeps what was picked, if it's still there.
function fillFilter(select, all, names) {
  const chosen = names.find(name => same(name) === same(select.value)) || '';
  select.replaceChildren(...['', ...names].map(name => {
    const option = element('option', '', name || all);
    option.value = name;
    return option;
  }));
  select.value = chosen;
}

function renderTagFilter() {
  const tags = tagsInUse(group);
  $('#tag').hidden = !tags.length;
  fillFilter($('#tag'), 'every type', tags);
}

// Offers only games of the type they picked.
function renderGameFilter() {
  const games = gamesPlayed(group.plays).map(({ name }) => name);
  const several = games.length > 1;
  $('#game-filter').hidden = !several;
  fillFilter($('#game-filter'), 'every game', several ? games.filter(game => !$('#tag').value || isTagged(group, game, $('#tag').value)) : []);
}

// How long this group's seasons are, or 0 if it has none. An older server doesn't say.
const seasonMonths = () => group.seasonMonths ?? 0;

const pastKey = ({ start }) => `${seasonMonths()}/${start}`; // A season of another length can start on the same day.

// The season that's picked in the menu of dates, or null if it's something else.
function seasonInView() {
  if (!seasonMonths()) return null;
  if ($('#period').value === 'season') return seasonOf(localDate(), seasonMonths());
  return pastSeasons(group.plays, seasonMonths(), localDate()).find(season => pastKey(season) === $('#period').value) || null;
}

// The seasons that are over and gave a trophy, latest first.
const champions = () => (seasonMonths() ? seasonChampions(group.plays, seasonMonths(), localDate()) : []);

// Who has trophies: lower-case name -> the seasons they won. The filters don't change it.
function trophiesWon() {
  const won = new Map();
  for (const season of champions()) for (const name of season.champions) won.set(same(name), [...(won.get(same(name)) || []), season.name]);
  return won;
}

function trophyBadge(number) {
  const badge = element('span', 'trophies');
  const cup = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  cup.append(svg('use', { href: '#trophy' }));
  badge.setAttribute('role', 'img');
  badge.setAttribute('aria-label', count(number, 'season trophy', 'season trophies'));
  badge.append(cup, number > 1 ? String(number) : '');
  return badge;
}

// The menu of dates. With seasons on, this one comes first and earlier ones last.
function fillPeriods() {
  const months = seasonMonths();
  const past = months ? pastSeasons(group.plays, months, localDate()) : [];
  const entries = [
    ...(months ? [['season', 'this season']] : []),
    ['all', 'all time'],
    ...(months === 12 ? [] : [['year', 'this year'], ['lastyear', 'last year']]), // Those are seasons already.
    ['month', 'this month'],
    ['custom', 'pick dates'],
  ];
  const settings = watching() || group.seasonMonths === undefined ? [] : [['settings', 'seasons…']];
  const drawn = JSON.stringify([entries, past, settings]);
  const select = $('#period');
  if (select.dataset.drawn === drawn) return; // Someone may have the menu open.
  const chosen = select.value;
  const option = ([value, name]) => Object.assign(element('option', '', name), { value });
  const earlier = element('optgroup');
  earlier.label = 'Earlier seasons';
  earlier.append(...past.map(season => option([pastKey(season), season.name])));
  select.replaceChildren(...entries.map(option), ...(past.length ? [earlier] : []), ...settings.map(option));
  select.dataset.drawn = drawn;
  select.value = chosen;
  if (!select.value) select.value = entries[0][0]; // It's gone, because the seasons changed.
}

// The games that count towards the race.
function playsInView() {
  const period = $('#period').value;
  const from = $('#period-from').value;
  const to = $('#period-to').value;
  const today = localDate();
  const season = seasonInView();
  return group.plays.filter(inFilter).filter(({ date }) => {
    if (season) return date <= today && date >= season.start && date <= season.end;
    if (period === 'all') return true;
    if (period === 'custom') return (!from || date >= from) && (!to || date <= to);
    if (period === 'lastyear') return date.startsWith(String(today.slice(0, 4) - 1));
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
  return { on: true, words: best === streaksOf(group.plays.filter(inFilter), name).best ? `${run}, a personal best` : run };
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
  periodShown = $('#period').value;
  const plays = playsInView();
  const ranked = standings(plays);
  const most = ranked[0]?.wins || 0;
  const spaces = Math.max(5, most);
  const dots = Math.min(spaces, 12);
  const next = new Map();
  const trophies = trophiesWon();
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
    const name = element('span', 'lane-name');
    name.append(element('strong', '', player.name));
    if (trophies.has(same(player.name))) name.append(trophyBadge(trophies.get(same(player.name)).length));
    label.append(name, element('span', '', `${count(player.wins, 'win')} in ${count(player.plays, 'game')}`));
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
  if (!group.plays.length) $('#tally').textContent = watching() ? 'Nobody’s on the board yet.' : 'Nobody’s on the board yet. Log your first game and the race is on.';
  else if (!plays.length) $('#tally').textContent = periodShown === 'season' && !filterInWords() ? 'No games this season yet. The next win takes the lead.' : 'No games in this stretch.';
  else if (top.plays === 1 || $('#game-filter').value) $('#tally').textContent = `${count(plays.length, 'game')} played so far.`;
  else $('#tally').textContent = `${count(plays.length, 'game')} played. ${top.name} hits the table most, ${count(top.plays, 'time')} so far.`;
  if (periodShown === 'season') $('#tally').textContent += ` This season ends ${new Date(`${seasonInView().end}T00:00:00`).toLocaleDateString('en', { month: 'long', day: 'numeric' })}.`;
}

function summary(play) {
  const { players, winners, team } = play;
  if (team === 'lost') return `${list(players)} lost to the game`;
  if (!winners.length) return `${list(players)}, no winner`;
  if (players.length === 1) return `${players[0]} won solo`;
  if (team === 'won') return `${list(players)} won together`;
  const others = players.filter(name => !wonBy(play, name));
  if (winners.length === 1) return `${winners[0]} beat ${list(others)}`;
  if (team === 'side') return `${list(winners)} won as a team, ahead of ${list(others)}`;
  return others.length ? `${list(winners)} tied, ahead of ${list(others)}` : `${list(winners)} tied`;
}

function renderNights() {
  const nights = new Map();
  $('#nights-filter').hidden = !filterInWords();
  $('#nights-filter').textContent = `${filterInWords()} only. Show all`;
  group.plays
    .filter(inFilter)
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
      if (photosOf(play).length) words.append(element('small', '', count(photosOf(play).length, 'photo')));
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
  welcomeGuest();
  assignPieces();
  $('#group-title').textContent = group.name;
  $('#group').classList.toggle('empty', !group.plays.length);
  document.body.classList.toggle('watching-only', watching());
  $('#player-piece').disabled = watching();
  $('#open-rivals').hidden = standings(group.plays).length < 2;
  document.title = `${group.name} · Boardmania`;
  remember(); // A friend may have changed the group's name.
  fillPeriods();
  renderTagFilter();
  renderGameFilter();
  renderRace();
  renderNights();
  refreshGames();
  refreshPlayers();
  refreshVote();
  refreshTable();
  if ($('#recap').open) {
    fillRecapPeriods(recapOfTonight());
    renderRecap();
  }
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
  $('#my-group-list').replaceChildren(...mine.map(({ id, name, watching: only }) => {
    const item = element('li');
    const link = element('a');
    const words = element('span', '', name);
    if (only) words.append(element('small', '', 'Just watching'));
    link.append(words);
    link.href = `/?group=${encodeURIComponent(id)}`;
    link.dataset.group = id;
    item.append(link);
    return item;
  }));
  $('#create-error').textContent = '';
  show('home');
}

function enterGroup(id, data) {
  iAm = { me: '', guest: '' };
  wontSay = false;
  groupId = id;
  group = data;
  positions = new Map();
  wholeRace = false;
  nightsShown = NIGHTS_AT_A_TIME;
  fillPeriods();
  $('#period').value = seasonMonths() ? 'season' : 'all';
  $('#tag').value = '';
  $('#game-filter').value = '';
  render();
  show('group');
  toTop();
  announceSeason();
}

async function openGroup(id) {
  const attempt = opening = {};
  groupId = id;
  group = null;
  show('loading');
  try {
    const data = await request(`/api/groups/${encodeURIComponent(id)}`);
    if (groupId !== id || opening !== attempt) return;
    enterGroup(id, data);
  } catch (error) {
    if (groupId !== id || opening !== attempt) return;
    const missing = error.status === 404;
    const next = nextLink(id);
    if (missing && next) { // This phone replaced the link. One step at a time, because the last try may not have reached the server.
      movePhone(id, next);
      history.replaceState({}, '', `/?group=${next}`);
      return openGroup(next);
    }
    if (missing) forget(id);
    $('#oops-title').textContent = missing ? 'We can’t find that group' : 'We lost the connection';
    $('#oops-text').textContent = missing ? 'Check that you have the whole link. If it was replaced, ask a friend for the new one.' : 'Your games are safe. Give it a moment and try again.';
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
    if (!isOpen(id) || !group) return false;
    if (group !== before) return catchUp(); // A game was logged or removed here meanwhile, so this answer may be too old.
    if (drawnOn === localDate() && JSON.stringify(data) === JSON.stringify(group)) return true;
    group = data;
    render();
    return true;
  } catch (error) {
    // The link was replaced, so don't let them send it on. A game they're logging stays, and tells them when they save it.
    if (error.noGroup && isOpen(id)) {
      if (groupId !== id) return catchUp(); // This phone replaced it, and the page has moved.
      if (!$('#log').open) route();
    }
    return false; // Otherwise the page still shows what it had.
  }
}

// Saves something and shows the group as it is afterwards. The reply is the whole group.
async function saveToGroup(path, method, body) {
  const id = groupId;
  const before = group;
  const data = await request(`/api/groups/${encodeURIComponent(id)}/${path}`, method, body);
  if (!isOpen(id)) return;
  if (group === before) {
    group = data;
    render();
  } else await catchUp(); // Something else changed meanwhile, so this answer may be too old.
}

// ---------- Seasons ----------

const chosenMonths = () => Number($('#season-lengths :checked').value);

function editSeasons() {
  release($('#seasons-save'));
  $(`#season-lengths [value='${seasonMonths()}']`).checked = true;
  $('#seasons-error').textContent = '';
  $('#trophy-rule').textContent = `A trophy takes a season of at least ${TROPHY_GAMES} games. If you change the length, they’re worked out again.`;
  showSeasonNow();
  showPart('#seasons-form', '#seasons-title');
}

function showSeasonNow() {
  $('#season-now').textContent = chosenMonths() ? `This season would be ${seasonOf(localDate(), chosenMonths()).name}.` : 'The race can count every game you’ve played.';
}

async function saveSeasons() {
  const id = groupId;
  const months = chosenMonths();
  $('#seasons-error').textContent = '';
  if (months === seasonMonths()) return $('#seasons').close();
  try {
    await saveToGroup('seasons', 'PUT', { months });
  } catch (error) {
    // The reply may be all that got lost, so look before saying anything.
    await catchUp();
    if (!isOpen(id) || !group) return;
    if (seasonMonths() !== months) throw error;
  }
  if (!isOpen(id) || !group) return;
  $('#period').value = seasonMonths() ? 'season' : 'all';
  renderRace();
  $('#seasons').close();
  toast(seasonMonths() ? `The race is on for ${seasonInView().name}.` : 'No more seasons. Every game counts.');
}

// Shows who won the last season, once on each phone.
function announceSeason() {
  const [season] = champions();
  if (!season || $('dialog[open]')) return;
  const key = `boardmania.season.${groupId}`;
  try {
    if (localStorage.getItem(key) >= season.end) return;
    localStorage.setItem(key, season.end);
  } catch { return; } // It can't remember, and would show this every time.
  const names = season.champions;
  $('#season-over-pieces').replaceChildren(...names.map(name => piece(name, 'on')));
  $('#season-over-title').textContent = `${list(names)} won ${season.name}!`;
  $('#season-over-words').textContent = `${count(season.wins, 'win')}${names.length > 1 ? ' each' : ''} in a season of ${count(season.games, 'game')}. A new race is on.`;
  $('#season-over-recap').onclick = () => {
    $('#season-over').close();
    $('#period').value = pastKey(season);
    renderRace();
    openRecap(false);
    $('#recap').addEventListener('close', () => { // Back to the race that's on now, unless they picked other dates.
      if ($('#period').value !== pastKey(season)) return;
      $('#period').value = 'season';
      renderRace();
    }, { once: true });
  };
  showPart('#season-over-part', '#season-over-title');
}

// ---------- What type of game it is ----------

const STARTER_TAGS = ['Strategy', 'Engine building', 'Party', 'Co-op', 'Cards', 'Dice'];

// Shows the types to pick from: the group's own, and a few ideas until it has some. `chosen` is changed as they tap.
function fillTagPicker(box, chosen) {
  const ours = tagsInUse(group, gamesOf(group));
  const tags = new Map();
  for (const tag of [...chosen, ...ours, ...STARTER_TAGS]) if (!tags.has(same(tag))) tags.set(same(tag), tag);
  const known = Math.max(chosen.length + ours.length, STARTER_TAGS.length);
  return fillPicker(box, chosen, [...tags.values()].slice(0, known), 24);
}

// Shows options to tap, with a box to add another of up to `max` letters. `chosen` is changed as they tap.
function fillPicker(box, chosen, shown, max) {
  const place = box.querySelector('.chips');
  const draw = () => place.replaceChildren(...shown.map(option => {
    const chip = element('button', '', option);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', chosen.includes(option));
    chip.addEventListener('click', () => {
      if (chosen.includes(option)) chosen.splice(chosen.indexOf(option), 1);
      else chosen.push(option);
      chip.setAttribute('aria-pressed', chosen.includes(option));
    });
    return chip;
  }));
  const input = box.querySelector('input');
  const add = () => {
    const typed = input.value.split(',').map(name => name.trim().slice(0, max).trim()).filter(Boolean);
    for (const name of typed) {
      const option = shown.find(other => same(other) === same(name)) || name;
      if (!shown.includes(option)) shown.push(option);
      if (!chosen.includes(option)) chosen.push(option);
    }
    input.value = '';
    if (typed.length) draw();
    return typed.length > 0;
  };
  input.value = '';
  input.onkeydown = event => { if (event.key === 'Enter' && add()) event.preventDefault(); };
  box.querySelector('.add-row button').onclick = () => { add(); input.focus(); };
  draw();
  return add; // Call it before saving, for one they typed but didn't add.
}

// Asks whether the most or the fewest points win. One of the two is always picked.
function fillScoring(box, lowest, onPick) {
  const chips = [['Most points', false], ['Fewest points', true]].map(([words, value]) => {
    const chip = element('button', '', words);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', value === lowest);
    chip.addEventListener('click', () => {
      chips.forEach(other => other.setAttribute('aria-pressed', other === chip));
      onPick(value);
    });
    return chip;
  });
  box.replaceChildren(...chips);
}

// ---------- Logging a game ----------

const steps = {
  1: { name: 'Game', title: () => 'What did you play?', next: 'Next' },
  2: { name: 'Players', title: game => `Who played${game}?`, next: 'Next' },
  3: { name: 'Winner', title: game => `Who won${game}?`, next: 'Save game' },
};

// Every change makes a new group object, so catchUp can tell that something changed.
// `changes` are what a saved game's reply says about who logged and changed it. An older server doesn't send any.
function setPlays(plays, changes = []) {
  const known = (group.changes ?? []).filter(entry => !changes.some(({ play }) => play === entry.play));
  group = { ...group, plays, changes: [...known, ...changes] };
  render();
}

const logError = message => { $('#log-error').textContent = message; };

// The last ones they played, and then the ones still waiting for a first time.
function recentGames() {
  const games = new Map();
  for (const { game } of [...group.plays].reverse()) if (!games.has(same(game))) games.set(same(game), game);
  const unplayed = gamesOf(group).filter(({ plays }) => !plays).map(({ name }) => name);
  return [...games.values(), ...unplayed].slice(0, 6);
}

// Everyone we know, most games first.
const regulars = () => playersOf(group).sort((a, b) => b.plays - a.plays).map(player => player.name);

// Still the same evening? Then it's probably the same people.
function tonight() {
  const last = group.plays.at(-1);
  return new Set(last && eveningOf(group, last) === eveningAt() ? last.players.map(same) : []);
}

// Starts with the players if they already know the game, and with `people` ticked if they said who's here.
function startLog(game = '', people = []) {
  const atTable = () => (people.length ? new Set(people) : tonight());
  draft = {
    editing: false,
    // Chosen here, so trying again after a lost reply updates this game instead of adding it twice.
    id: randomId(12),
    step: 1,
    game: '',
    tags: [], // the types picked for a game that has none yet
    fresh: true, // until they choose the players
    names: regulars(),
    playing: atTable(),
    winners: new Set(),
    ending: '', // or 'won', 'lost' or 'nobody', when it didn't come down to who won
    joint: '', // or 'tie' or 'side', once they say how several people won
    scores: new Map(), // lower-case name -> what they typed
    scoring: null, // { game, lowest } once they say whether the most or the fewest points win
    note: '',
    photos: [],
    removed: [], // ids of saved photos they took off
  };
  openLog(localDate());
  if (gamesOf(group).some(({ name }) => same(name) === same(game))) {
    draft.game = game;
    goToStep(2);
    draft.fresh = true; // They haven't touched the players yet.
  } else if (game) {
    $('#game').value = game;
    afterTyping();
  }
  asSaved.set($('#log'), filledIn($('#log')));
  // A friend may have renamed someone since this page loaded, so use the latest names if they arrive in time.
  const mine = draft;
  const known = group;
  catchUp().then(() => {
    if (draft !== mine || !mine.fresh || !group || group === known) return;
    Object.assign(mine, { names: regulars(), playing: atTable() });
    if (mine.step === 2) renderPlayerTiles();
  });
}

// Opens the same three questions, already answered.
function startEdit(play) {
  const played = new Set(play.players.map(same));
  const onlyTime = group.plays.filter(({ game }) => same(game) === same(play.game)).length === 1;
  const carried = onlyTime ? tagsOf(group, play.game) : []; // A corrected name keeps its types.
  draft = {
    editing: true,
    was: play.game,
    id: play.id,
    step: 1,
    game: play.game,
    tags: [...carried],
    carried,
    fresh: false,
    names: [...play.players, ...regulars().filter(name => !played.has(same(name)))],
    playing: played,
    winners: new Set(play.team === 'won' ? [] : play.winners.map(same)),
    ending: play.team === 'side' ? '' : play.team || (play.winners.length ? '' : 'nobody'),
    joint: play.team === 'side' ? 'side' : play.winners.length > 1 && !play.team ? 'tie' : '',
    scores: new Map(play.scores.flatMap((score, index) => (score === null ? [] : [[same(play.players[index]), String(score)]]))),
    scoring: null,
    note: play.note ?? '',
    photos: photosOf(play).map(({ id }) => ({ id, url: photoUrl(id), saved: true })),
    removed: [],
    resultBefore: resultOf(play.players, play.winners, play.scores, play.team),
  };
  openLog(play.date);
  asSaved.set($('#log'), filledIn($('#log')));
}

function openLog(date) {
  assignPieces();
  release($('#log-next'));
  $('#log-form').reset();
  $('#date').value = date;
  showScores(draft.scores.size > 0);
  $('#note').value = draft.note;
  showNote(draft.note !== '');
  renderDraftPhotos();
  const games = recentGames();
  $('#game-label').textContent = games.length ? 'Something else' : 'Name of the game';
  $('#game-chips').replaceChildren(...games.map(gameChip));
  draft.addTag = fillTagPicker($('#log-tags'), draft.tags);
  $('#log').showModal();
  goToStep(1);
}

// A game they can pick with one tap.
function gameChip(game) {
  const chip = element('button', '', game);
  chip.type = 'button';
  chip.addEventListener('click', () => {
    // Types they just picked still count if they were asked about this game, and still can see the question.
    const typed = $('#game').value.trim();
    const meant = [spelling(typed), ...matchingGames(group, typed)].some(name => same(name) === same(game));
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

// Offers the group's games that look like what's typed. Only asks for a type if the game has none yet.
function afterTyping() {
  const typed = $('#game').value.trim();
  // While correcting a game, its own old name isn't a suggestion.
  const others = draft.editing ? group.plays.filter(({ id }) => id !== draft.id) : group.plays;
  const games = draft.editing ? group.games.filter(({ name }) => name !== same(draft.was)) : group.games;
  const matches = matchingGames({ ...group, plays: others, games }, typed);
  const exact = matches.length === 1 && matches[0] === typed;
  $('#game-matches').hidden = !matches.length || exact;
  $('#game-matches .chips').replaceChildren(...matches.map(gameChip));
  $('#log-tags').hidden = !typed || tagsOf(group, spelling(typed)).length > 0;
}

// Uses the spelling the group already has. When fixing a game, what they type is what they get.
const spelling = typed => (!draft.editing && gameCalled(typed)) || typed;

// The group's own name for a game, or '' if it doesn't have it.
function gameCalled(typed) {
  const names = gamesOf(group).map(({ name }) => name);
  // The closest match wins, so "Uno!" stays "Uno!" in a group that plays both that and "Uno".
  return names.find(name => same(name) === same(typed)) || names.find(name => plain(name) && plain(name) === plain(typed)) || '';
}

function goToStep(step) {
  draft.step = step;
  $('#log').dataset.at = step;
  $('#log-title').textContent = steps[step].title(draft.game.length <= 24 ? ` ${draft.game}` : '');
  $('#log-next').textContent = step === 3 && draft.editing ? 'Save changes' : steps[step].next;
  $('#log-steps').replaceChildren(...Object.entries(steps).map(([number, { name }]) => {
    const at = Number(number);
    if (at >= step) return element(at === step ? 'strong' : 'span', '', name);
    const button = element('button', '', name);
    button.type = 'button';
    button.addEventListener('click', () => goToStep(at));
    return button;
  }));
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
    renderScoring();
    showSignature();
  }
  $('#log-page').scrollTop = 0;
  if (step === 1 && !$('#game-chips').children.length) $('#game').focus();
  else if (step === 2 && !draft.names.length) $('#new-player').focus();
  else $('#log-title').focus();
}

function tile(name, marker, checked, onChange) {
  const label = element('label', name.split(/\s/).some(word => word.length > 9) ? 'tile long' : 'tile');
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

// This game's players first, because one of them is probably holding the phone.
function peopleHere(players = chosenPlayers()) {
  return [...players, ...regulars().filter(name => !players.some(player => same(player) === same(name)))];
}

function showSignature() {
  if (!group) return; // They went back to the start.
  $('#log-as').hidden = !signature();
  $('#log-as span').textContent = `${draft.editing ? 'Changing this' : 'Logging this'} as ${signature()}.`;
}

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
    showJoint();
  }));
  const endings = alone ? { lost: 'The game won', nobody: 'Just for fun' } : { won: 'We all won', lost: 'We all lost', nobody: 'Nobody won' };
  const endingTiles = Object.entries(endings).map(([ending, words]) => {
    const node = tile(words, null, draft.ending === ending, checked => {
      draft.winners.clear();
      draft.ending = checked ? ending : '';
      uncheck([...winnerTiles, ...endingTiles.filter(other => other !== node)]);
      showJoint();
    });
    return node;
  });
  $('#winner-tiles').replaceChildren(...winnerTiles);
  $('#ending-tiles').replaceChildren(...endingTiles);
  $('#tie-hint').hidden = alone;
  showJoint();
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

// How several people won: 'tie', 'side' for a team, or '' if they haven't said. If they won this game as a team last time,
// they probably did again.
function jointWin() {
  if (draft.winners.size < 2) return '';
  const last = group?.plays.findLast(({ game, team, winners }) => same(game) === same(draft.game) && winners.length > 1 && team !== 'won');
  return draft.joint || (last?.team === 'side' ? 'side' : '');
}

// With several winners, asks how they won. That takes the place of the other endings.
function showJoint() {
  const several = draft.winners.size > 1;
  $('#tie-hint').textContent = several ? 'Did they tie, or win as a team?' : 'More than one winner? Tap them all.';
  $('#joint-tiles').hidden = !several;
  $('#ending-tiles').hidden = several;
  $('#joint-tiles').replaceChildren(...Object.entries({ tie: 'They tied', side: 'They won as a team' }).map(([joint, words]) => {
    const node = tile(words, null, jointWin() === joint, () => {
      draft.joint = joint;
      showPlacesHint();
    });
    Object.assign(node.firstChild, { type: 'radio', name: 'joint' });
    return node;
  }));
  showPlacesHint();
}

// Everyone who didn't win, when somebody did.
const runnersUp = () => (draft.winners.size ? chosenPlayers().filter(name => !draft.winners.has(same(name))) : []);

// Whether the fewest points win this game: what they just said, or else what the group said before.
// While its name is being corrected, that's what goes for the old name.
function draftLowest() {
  if (draft.scoring && same(draft.scoring.game) === same(draft.game)) return draft.scoring.lowest;
  return lowestWins(group, draft.editing && !gameCalled(draft.game) ? draft.was : draft.game);
}

function renderScoring() {
  if (!group) return; // They went back to the start.
  fillScoring($('#log-scoring'), draftLowest(), lowest => {
    logError('');
    draft.scoring = { game: draft.game, lowest };
  });
}

// Says what the scores are good for, when there is a 2nd and 3rd to work out.
function showPlacesHint() {
  $('#places-hint').hidden = runnersUp().length < 2 || jointWin() === 'side';
}

// One score per player, or null for those without one.
const draftScores = players => players.map(name => (draft.scores.get(same(name)) ? Number(draft.scores.get(same(name))) : null));

// Who won and with what scores, to tell whether an edit changed either.
const resultOf = (players, winners, scores, team) => JSON.stringify([team, ...players.map((name, index) => [same(name), winners.includes(name), scores[index] ?? null]).sort()]);

// What's wrong if someone has a better score than a winner, or ''. A game saved like that can still get a new note or date.
// A team wins with its points together, so nobody on it needs the best.
function scoreProblem(players) {
  if (jointWin() === 'side') return '';
  const winners = players.filter(name => draft.winners.has(same(name)));
  const scores = draftScores(players);
  const lowest = draftLowest();
  const best = outscored(players, winners, scores, lowest);
  if (!best.length || (!draft.scoring && resultOf(players, winners, scores, '') === draft.resultBefore)) return '';
  const [most, other] = lowest ? ['fewest', 'Most'] : ['most', 'Fewest'];
  // Maybe it's only the other way round.
  const fix = outscored(players, winners, scores, !lowest).length ? 'Change who won, or fix the scores.' : `Change who won, fix the scores, or tap “${other} points”.`;
  return `${list(best)} ${best.length === 1 ? 'has' : 'have'} the ${most} points. ${fix}`;
}

// How the server keeps an ending. A winning team with everyone in it beat the game.
function teamResult(players) {
  if (jointWin() === 'side') return draft.winners.size === players.length ? 'won' : 'side';
  return draft.ending === 'nobody' ? '' : draft.ending;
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

// ---------- Photos ----------

const MOST_PHOTOS = 6;
const MISSED = 'The game is saved, but not all of its photos. Change the game to add them again.';
const photosOf = play => (group.photos ?? []).filter(photo => photo.play === play.id);
const photoUrl = id => `/api/groups/${encodeURIComponent(groupId)}/photos/${id}`;

// Draws a smaller copy, which is quick to send and doesn't say where it was taken.
async function shrinkPhoto(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    for (const [longest, quality] of [[1600, .8], [1600, .6], [1000, .6]]) {
      const scale = Math.min(1, longest / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = element('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const pen = canvas.getContext('2d');
      pen.fillStyle = '#fff'; // See-through parts would turn black.
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      const small = await new Promise(done => { canvas.toBlob(done, 'image/jpeg', quality); });
      if (small && small.size <= 900000) return small;
    }
  } catch { /* Not a picture this browser can open. */ } finally {
    URL.revokeObjectURL(image.src);
  }
  return null;
}

async function addPhotos(files) {
  const adding = draft;
  logError('');
  let problem = '';
  for (const file of files) {
    if (adding.photos.length >= MOST_PHOTOS) { problem = `A game can have up to ${MOST_PHOTOS} photos.`; break; }
    const small = await shrinkPhoto(file);
    if (draft !== adding || !$('#log').open) return; // They closed it, or started another game.
    if (!small) { problem = 'We couldn’t open one of those photos. Try another one.'; continue; }
    adding.photos.push({ id: randomId(12), small, url: URL.createObjectURL(small) });
    renderDraftPhotos();
  }
  if (problem) logError(problem);
}

function renderDraftPhotos() {
  $('#add-photos').hidden = draft.photos.length >= MOST_PHOTOS;
  $('#draft-photos').replaceChildren(...draft.photos.map((photo, index) => {
    const item = element('li');
    const image = element('img');
    image.src = photo.url;
    image.alt = `Photo ${index + 1}`;
    const remove = element('button', 'icon-button');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Take off photo ${index + 1}`);
    const icon = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    icon.append(svg('path', { d: 'M5 5l14 14M19 5L5 19' }));
    remove.append(icon);
    remove.addEventListener('click', () => {
      if ($('#log-next').disabled) return; // It's being saved.
      draft.photos.splice(index, 1);
      if (photo.saved) draft.removed.push(photo.id);
      if (photo.small) URL.revokeObjectURL(photo.url);
      renderDraftPhotos();
      ($('#draft-photos').querySelectorAll('button')[Math.min(index, draft.photos.length - 1)] || $('#add-photos')).focus();
    });
    item.append(image, remove);
    return item;
  }));
}

// Sends the photos of a game that's just been saved, one at a time, and removes the ones they took off.
// Remembers what got through, so trying again only does the rest.
async function savePhotos(id, saving, tell) {
  const address = photo => `/api/groups/${encodeURIComponent(id)}/plays/${saving.id}/photos/${photo}`;
  const keep = ({ photos }) => {
    if (isOpen(id) && group) group = { ...group, photos: [...(group.photos ?? []).filter(photo => photo.play !== saving.id), ...photos] };
  };
  while (saving.removed.length) {
    keep(await request(address(saving.removed[0]), 'DELETE'));
    saving.removed.shift();
  }
  const waiting = saving.photos.filter(photo => !photo.saved);
  for (const [index, photo] of waiting.entries()) {
    tell(waiting.length > 1 ? `Sending photo ${index + 1} of ${waiting.length}…` : 'Sending the photo…');
    keep(await request(address(photo.id), 'PUT', photo.small));
    photo.saved = true;
  }
}

function renderPlayPhotos(play) {
  const photos = photosOf(play);
  $('#play-photos').replaceChildren(...photos.map(({ id }, index) => {
    const item = element('li');
    const button = element('button', 'play-photos-open');
    button.type = 'button';
    button.append(photoImage(play, id, index, photos.length));
    button.addEventListener('click', () => showPhotos(play, photos, index));
    item.append(button);
    return item;
  }));
}

function photoImage(play, id, index, total) {
  const image = element('img');
  image.src = photoUrl(id);
  image.alt = `${play.game}, photo ${index + 1} of ${total}`;
  return image;
}

// Shows them as large as the screen allows, starting with the one they tapped.
function showPhotos(play, photos, index) {
  const strip = $('#photo-strip');
  strip.replaceChildren(...photos.map(({ id }, at) => photoImage(play, id, at, photos.length)));
  $('#photo').showModal();
  strip.focus();
  strip.scrollLeft = index * strip.clientWidth;
  renderArrows();
}

const photoAt = () => Math.round($('#photo-strip').scrollLeft / $('#photo-strip').clientWidth);

function turnPhoto(by) {
  const strip = $('#photo-strip');
  strip.scrollTo({ left: (photoAt() + by) * strip.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function renderArrows() {
  $('#photo-before').hidden = photoAt() <= 0;
  $('#photo-next').hidden = photoAt() >= $('#photo-strip').children.length - 1;
}

// The names in a box, with commas between them. Cutting a long one can leave half an emoji at the end, which wouldn't be stored as it is.
const namesIn = box => box.value.split(',').map(name => name.trim().slice(0, 40).replace(/[\uD800-\uDBFF]$/, '').trim()).filter(Boolean);

function addPlayers() {
  const typed = namesIn($('#new-player'));
  for (const name of typed) {
    if (!draft.names.some(known => same(known) === same(name))) draft.names.push(name);
    draft.playing.add(same(name));
  }
  $('#new-player').value = '';
  if (typed.length) { draft.fresh = false; logError(''); assignPieces(); renderPlayerTiles(); }
  return typed.length > 0;
}

// What to say after a game: who won, and the biggest thing that changed.
function cheer(play) {
  const words = result(play);
  const change = play.winners.length > 3 ? '' : whatChanged(group.plays, play);
  return change ? `${words.slice(0, -1)} ${change}!` : words;
}

function result({ game, players, winners, team }) {
  if (team === 'lost') return `${game} won this time. Rematch?`;
  if (team === 'won' && players.length > 1) return `You beat ${game} together!`;
  if (team === 'side') return winners.length > 3 ? `A team of ${winners.length} wins ${game}!` : `${list(winners)} win ${game} as a team!`;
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
    if (draft.winners.size > 1 && !jointWin()) {
      logError('Did they tie, or win as a team? Tap one.');
      $('#joint-tiles').scrollIntoView({ block: 'center' }); // With many players it's further down.
      return;
    }
    const badScore = [...$('#score-rows').querySelectorAll('input')].find(input => !input.validity.valid);
    if (badScore) { logError('Scores need to be numbers.'); badScore.focus(); return; }
    const problem = scoreProblem(chosenPlayers());
    if (problem) return logError(problem);
    if (!$('#date').value) return logError('Pick the day you played.');
    const id = groupId;
    const saving = draft;
    const players = chosenPlayers();
    const by = await sign(peopleHere());
    if (by === null || draft !== saving || !$('#log').open) return; // They went back, or left while it was asking.
    showSignature();
    const details = {
      game: draft.game,
      date: $('#date').value,
      players,
      winners: players.filter(name => draft.winners.has(same(name))),
      team: teamResult(players),
      scores: draftScores(players),
      note: $('#note').value.trim().slice(0, 500),
    };
    if (details.scores.every(value => value === null)) details.scores = []; // How the server keeps a game without scores.
    // Types that only came along with a corrected name are for a new name, not for a game the group already has.
    const leftAlone = saving.carried?.join() === saving.tags.join() && gamesOf(group).some(({ name }) => same(name) === same(saving.game));
    const tags = saving.tags.length && !leftAlone && !tagsOf(group, saving.game).length ? { tags: saving.tags } : {};
    const lowest = draftLowest();
    const scoring = lowest === lowestWins(group, saving.game) ? {} : { lowestWins: lowest };
    // A game that was only misspelled moves to its right name on the list. Picking another game leaves the first one there.
    const misspelled = saving.editing && same(saving.game) !== same(saving.was) && alike(saving.was, saving.game) ? { misspelled: true } : {};
    const newPhotos = saving.photos.some(photo => !photo.saved) || saving.removed.length > 0;
    const photosChanged = newPhotos && !saving.noted ? { photosChanged: true } : {}; // Trying again isn't another change.
    const stillOpen = () => draft === saving && $('#log').open; // They may have closed it, or started another game.
    let reply;
    try {
      const plays = `/api/groups/${encodeURIComponent(id)}/plays`;
      reply = saving.editing ? await request(`${plays}/${saving.id}`, 'PUT', { ...details, ...tags, ...scoring, ...misspelled, ...photosChanged, by }) : await request(plays, 'POST', { id: saving.id, ...details, ...tags, ...scoring, by });
    } catch (error) {
      if (saving.editing && error.status === 404 && !error.noGroup) {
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
      const entry = isOpen(id) && group?.plays.find(({ id: playId }) => playId === saving.id);
      if (saving.editing) {
        const changed = entry && Object.keys(details).every(key => JSON.stringify(entry[key]) === JSON.stringify(details[key]));
        toast(changed ? `${saving.game} is updated.` : `${saving.game} may not have been updated. Open it again to check.`);
      } else if (entry) toast(`${saving.game} is in the books.`);
      else if (current && isOpen(id)) toast(`${saving.game} wasn’t saved. Please log it again.`);
      else toast(`${saving.game} may not have been saved. Reload the page before logging it again.`);
      return;
    }
    const { changes, ...play } = reply;
    saving.noted = true;
    let missed = false; // The game is saved by now, whatever happens to its photos.
    if (newPhotos) {
      const words = $('#log-next').textContent;
      try {
        await savePhotos(id, saving, message => { if (stillOpen()) $('#log-next').textContent = message; });
      } catch (error) {
        if (stillOpen()) {
          saving.unsure = true;
          throw new Error(`The game is saved, but not all of its photos. ${error.message}`);
        }
        missed = true;
      } finally {
        if (stillOpen()) $('#log-next').textContent = words;
      }
    }
    if (stillOpen()) $('#log').close();
    if (!isOpen(id)) return;
    if (!group) return openGroup(id); // They left and came back; what's loading may not have this game yet.
    const said = { ...tags, ...scoring };
    if (Object.keys(said).length) group = { ...group, games: [...group.games.filter(({ name }) => name !== same(play.game)), { tags: [], ...group.games.find(({ name }) => name === same(play.game)), name: same(play.game), ...said }] };
    if (saving.editing) {
      const renamed = group.plays.some(entry => entry.id === play.id && same(entry.game) !== same(play.game));
      setPlays(group.plays.map(entry => (entry.id === play.id ? play : entry)), changes);
      toast(missed ? MISSED : `${play.game} is updated.`);
      if (renamed) await catchUp(); // Its ratings moved along, and its place on the list if it was misspelled.
      return;
    }
    setPlays([...group.plays.filter(entry => entry.id !== play.id), play], changes);
    toTop();
    toast(missed ? MISSED : cheer(play));
  }
}

// ---------- One game ----------

function showPlay(play) {
  openPlay = play;
  $('#play-title').textContent = play.game;
  $('#play-date').textContent = `${dayName(play.date)}${play.team === 'side' ? ' · Won as a team' : ''}`;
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
  showPlayNote();
  renderPlayPhotos(play);
  $('#play-history').replaceChildren(...(group.changes ?? []).filter(change => change.play === play.id).map(({ kind, name, at }) => {
    const when = new Date(at);
    const words = `${kind === 'logged' ? 'Logged' : 'Changed'} ${name ? `by ${name}, ` : ''}${onDay(localDate(when))} at ${when.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })}`;
    return element('li', '', words);
  }));
  $('#play-error').textContent = '';
  askToRemove(false);
  release($('#play-remove-yes'));
  release($('#play-edit'));
  release($('#play-note-save'));
  arrive($('#play'), '#play');
  if (!$('#play').open) $('#play').showModal();
  $('#play-heading').focus();
}

// What they were writing, unless a friend has changed the note since.
function unsavedNote({ id, note = '' }) {
  const unsaved = unsavedNotes.get(id);
  return unsaved?.from === note ? unsaved.text : undefined;
}

// Shows what happened, with a button to change it.
function showPlayNote() {
  const { note } = openPlay;
  $('#play-note-form').hidden = true;
  $('#play-note').hidden = !note;
  $('#play-note').textContent = note;
  $('#play-note-edit').hidden = false;
  $('#play-note-edit').textContent = unsavedNote(openPlay) !== undefined ? 'Finish what you were writing' : note ? 'Edit what happened' : 'Add what happened';
  $('#play-history').hidden = $('#play-actions').hidden = false;
  nameX($('#play'));
}

function editPlayNote() {
  const shown = openPlay;
  const box = $('#play-note-text');
  const fill = () => { box.value = unsavedNote(openPlay) ?? openPlay.note ?? ''; };
  fill();
  $('#play-note-error').textContent = '';
  $('#play-note').hidden = $('#play-note-edit').hidden = $('#play-history').hidden = $('#play-actions').hidden = true;
  $('#play-note-form').hidden = false;
  nameX($('#play'), true);
  box.focus(); // Straight away, because iPhones only open the keyboard during the tap.
  box.setSelectionRange(box.value.length, box.value.length);
  // A friend may have changed it since this page loaded, so start from the latest if it arrives before they type.
  catchUp().then(() => {
    const latest = group?.plays.find(({ id }) => id === shown.id);
    if (openPlay !== shown || !latest || $('#play-note-form').hidden || unsavedNotes.has(shown.id) || latest.note === shown.note) return;
    openPlay = latest;
    fill();
  });
}

function keepUnsavedNote() {
  $('#play-note-error').textContent = '';
  const { id, note: from = '' } = openPlay;
  const { value } = $('#play-note-text');
  if (value === from) unsavedNotes.delete(id);
  else unsavedNotes.set(id, { from, text: value });
}

async function savePlayNote() {
  const id = groupId;
  const play = openPlay;
  const note = $('#play-note-text').value.trim().slice(0, 500).trim();
  const stillOpen = () => openPlay === play && $('#play').open && !$('#play-note-form').hidden;
  const done = () => {
    unsavedNotes.delete(play.id);
    if (stillOpen()) showPlay(group.plays.find(entry => entry.id === play.id));
    toast(note ? 'Your note is saved.' : 'The note is gone.');
  };
  if (note === (play.note ?? '')) {
    unsavedNotes.delete(play.id);
    showPlayNote();
    return $('#play-note-edit').focus();
  }
  const by = await sign(peopleHere(play.players));
  if (!stillOpen() || !isOpen(id)) return; // They left while it was asking.
  try {
    const { changes, ...saved } = await request(`/api/groups/${encodeURIComponent(groupId)}/plays/${play.id}`, 'PATCH', { note, by });
    if (!isOpen(id) || !group) return;
    setPlays(group.plays.map(entry => (entry.id === play.id ? saved : entry)), changes);
  } catch (error) {
    // The reply may be all that got lost, or a friend removed the game, so look before saying anything.
    const current = await catchUp();
    if (!isOpen(id) || !group) return;
    const entry = group.plays.find(({ id: playId }) => playId === play.id);
    if (current && !entry) {
      if (stillOpen()) $('#play').close();
      return toast(`${play.game} was removed by a friend, so it can’t be changed.`);
    }
    if (!current || entry.note !== note) throw error;
  }
  done();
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
    if (error.status !== 404 || error.noGroup) { // A 404 means a friend already removed it, unless the link was replaced.
      if (openPlay.id === play.id && $('#play').open) throw error;
      const current = await catchUp();
      const gone = isOpen(id) && group && !group.plays.some(entry => entry.id === play.id);
      if (gone) toast(`${play.game} is off the board.`);
      else if (current && isOpen(id)) toast(`${play.game} wasn’t removed. Please try again.`);
      else toast(`${play.game} may not have been removed. Reload the page to check.`);
      return;
    }
  }
  if (openPlay.id === play.id) $('#play').close();
  if (!isOpen(id)) return;
  if (!group) return openGroup(id);
  setPlays(group.plays.filter(entry => entry.id !== play.id));
  toast(`${play.game} is off the board.`);
}

// ---------- Games ----------

function renderGames() {
  const focused = [...$('#game-list').children].findIndex(item => item.contains(document.activeElement));
  const spelled = new Map(standings(group.plays).map(({ name }) => [same(name), name]));
  const games = gamesOf(group);
  $('#no-games').hidden = games.length > 0;
  $('#game-list').replaceChildren(...games.map(({ name, plays }) => {
    const item = element('li');
    const button = element('button');
    const words = element('strong', '', name);
    const tags = tagsOf(group, name);
    button.type = 'button';
    const stars = plays && averageStars(ratingsOf(group, name));
    const more = [stars && `★ ${stars.toFixed(1)}`, ...tags].filter(Boolean);
    if (more.length) words.append(element('small', '', more.join(', ')));
    const owners = ownersOf(group, name);
    if (owners.length) words.append(element('small', '', ownedBy(owners)));
    const champions = championsOf(group.plays, name).map(champion => spelled.get(same(champion.name)));
    const mark = champions.length === 1 ? piece(champions[0], 'on') : die(champions.length > 1);
    if (champions.length) {
      mark.removeAttribute('aria-hidden');
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', `Champion: ${list(champions)}.`);
    }
    button.append(mark, words, element('span', '', plays ? count(plays, 'play') : 'Unplayed'));
    button.addEventListener('click', () => showGame(name));
    item.append(button);
    return item;
  }));
  $('#game-list').children[focused]?.firstChild.focus();
}

const ownedBy = owners => `Owned by ${list(owners)}`;

function showGames() {
  renderGames();
  showPart('#games-all', '#games-title');
}

function showGame(name) {
  const game = gamesOf(group).find(entry => same(entry.name) === same(name));
  if (!game) return showGames(); // A friend removed it, or the last time it was played.
  openGame = game.name;
  $('#game-title').textContent = openGame;
  renderGamePlays(game);
  $('#game-tags').replaceChildren(...tagsOf(group, openGame).map(tag => element('span', '', tag)));
  $('#game-error').textContent = '';
  release($('#game-remove'));
  renderOwners();
  renderChampion();
  renderStars();
  showPart('#game-page', '#game-title');
}

function renderGamePlays({ plays, last }) {
  $('#game-plays').textContent = plays ? `${count(plays, 'play')}. Last played: ${dayName(last)}.` : 'Not played yet.';
  if (lowestWins(group, openGame)) $('#game-plays').textContent += ' The fewest points win.';
  $('#game-stars').hidden = !plays; // You can't like it before you've tried it.
  $('#game-remove').hidden = plays > 0;
}

function renderOwners() {
  const owners = ownersOf(group, openGame);
  $('#game-owners').textContent = owners.length ? `${ownedBy(owners)}.` : '';
}

// Only for a game nobody has played: the others are on the list because of their plays.
async function removeGame() {
  const id = groupId;
  const game = openGame;
  await saveToGroup('remove-game', 'POST', { game });
  if (!isOpen(id) || !group) return;
  const played = group.plays.some(play => same(play.game) === same(game)); // A friend was quicker.
  if ($('#games').open && !$('#game-page').hidden && openGame === game) showGame(game);
  toast(played ? `${game} was just played, so it stays.` : `${game} is off the list.`);
}

function renderChampion() {
  const champions = championsOf(group.plays, openGame).map(champion => ({ ...champion, name: playerCalled(champion.name) }));
  $('#game-champion').hidden = $('#champion-rule').hidden = !champions.length;
  if (!champions.length) return;
  const names = champions.map(({ name }) => name);
  $('#champion-pieces').replaceChildren(...names.slice(0, 3).map(name => piece(name, 'on')));
  $('#champion-title').textContent = names.length > 1 ? `${list(names)} share the title` : `${names[0]} is the champion`;
  const [{ since, defended }] = champions;
  const often = ['', ', defended once', ', defended twice'][defended] ?? `, defended ${defended} times`;
  if (names.length === 1) $('#champion-words').textContent = `Since ${onDay(since)}${often}.`;
  else if (champions.every(champion => champion.since === since)) $('#champion-words').textContent = `Since ${onDay(since)}.`;
  else $('#champion-words').textContent = `${champions.map(champion => `${champion.name} since ${onDay(champion.since)}`).join('; ')}.`;
}

function star(filled) {
  const node = svg('svg', { class: filled ? 'star filled' : 'star', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  node.append(svg('use', { href: '#star' }));
  return node;
}

function renderStars() {
  if (!group) return; // They went back to the start.
  const game = openGame;
  const me = whoAmI();
  const ratings = ratingsOf(group, game);
  const mine = ratings.find(({ name }) => name === me)?.stars || 0;
  const average = averageStars(ratings);
  const focused = [...$('#my-stars').children].indexOf(document.activeElement);
  $('#stars-title').textContent = average ? `${average.toFixed(1)} stars from ${count(ratings.length, 'player')}` : watching() ? 'Nobody has rated it yet' : 'Did you like it?';
  $('#my-stars').replaceChildren(...[1, 2, 3, 4, 5].map(stars => {
    const button = element('button');
    button.type = 'button';
    button.disabled = savingStars;
    button.setAttribute('aria-label', count(stars, 'star'));
    button.setAttribute('aria-pressed', stars === mine);
    button.append(star(stars <= mine));
    button.addEventListener('click', () => {
      const rate = name => name && saveStars(game, name, stars === mine && name === me ? 0 : stars);
      if (me) rate(me);
      else askWhoIAm(rate);
    });
    return button;
  }));
  if (focused >= 0) $('#my-stars').children[focused].focus();
  $('#stars-other').hidden = !me;
  $('#stars-as span').textContent = !me ? 'Tap a star to add your rating.' : mine ? `Your rating, ${me}. Tap it again to take it back.` : `Tap to rate it as ${me}.`;
  $('#all-stars').replaceChildren(...ratings.map(({ name, stars }) => {
    const item = element('li');
    const row = element('span', 'stars');
    row.setAttribute('role', 'img');
    row.setAttribute('aria-label', count(stars, 'star'));
    row.append(...[1, 2, 3, 4, 5].map(at => star(at <= stars)));
    item.append(piece(name), element('strong', '', name), row);
    return item;
  }));
}

// One at a time, so that two quick taps can't overtake each other.
async function saveStars(game, name, stars) {
  if (savingStars) return;
  const id = groupId;
  let problem = '';
  $('#game-error').textContent = '';
  savingStars = true;
  renderStars();
  try {
    await saveToGroup('rating', 'PUT', { game, name, stars });
  } catch (error) {
    problem = error.message;
    await catchUp(); // A friend may have changed their name.
  }
  savingStars = false;
  if (!group) return;
  refreshGames();
  if (!isOpen(id) || openGame !== game || !$('#games').open || $('#game-page').hidden) return; // They went on to something else.
  $('#game-error').textContent = problem;
  const focused = document.activeElement; // Saving takes the focus off the stars, so give it back unless it moved on.
  if (focused === document.body || focused === $('#games') || $('#my-stars').contains(focused)) $(`#my-stars button:nth-child(${stars || 1})`).focus();
}

// Redraws what can change in the games while they're looking.
function refreshGames() {
  if (!$('#games').open) return;
  if (!$('#games-all').hidden) renderGames();
  if ($('#game-page').hidden) return;
  const game = gamesOf(group).find(({ name }) => same(name) === same(openGame));
  if (game) renderGamePlays(game);
  renderOwners();
  renderChampion();
  renderStars();
}

// Fills in the form for a game in the group, or an empty one to add a game. `owners` are picked already.
function fillGameForm(game = '', owners = ownersOf(group, game)) {
  const before = { tags: tagsOf(group, game), owners: ownersOf(group, game), lowest: lowestWins(group, game) };
  const form = { game, before, tags: [...before.tags], owners: [...owners], lowest: before.lowest, sent: { tags: false, lowest: false, owners: [] } };
  // Anyone in the group can own a game, and so can someone who hasn't played yet.
  const names = new Map();
  for (const name of [...owners, ...regulars()]) if (!names.has(same(name))) names.set(same(name), name);
  form.addTag = fillTagPicker($('#game-tag-picker'), form.tags);
  fillScoring($('#game-scoring'), form.lowest, lowest => { form.lowest = lowest; });
  form.addOwner = fillPicker($('#owner-picker'), form.owners, [...names.values()], 40);
  gameForm = form;
  $('#game-name').value = game;
  $('#game-form-error').textContent = '';
}

function editGame() {
  release($('#game-save'));
  fillGameForm(openGame);
  $('#game-form-title').textContent = `Edit ${openGame}`;
  $('#game-name-hint').hidden = false;
  $('#game-save').textContent = 'Save';
  $('#game-another').hidden = true;
  showPart('#game-form', '#game-form-title');
}

function newGame() {
  release($('#game-save'));
  fillGameForm();
  $('#game-form-title').textContent = 'Add a game';
  $('#game-name-hint').hidden = true;
  $('#game-save').textContent = 'Add game';
  $('#game-another').hidden = false;
  showPart('#game-form', '#game-form-title');
  $('#game-name').focus();
}

const isFilling = form => gameForm === form && $('#games').open && !$('#game-form').hidden;

// What they filled in, with a type or owner that's still in its box. Throws if something is off.
function readGameForm() {
  const form = gameForm;
  form.addTag();
  form.addOwner();
  $('#game-form-error').textContent = '';
  const name = $('#game-name').value.trim();
  if (!name) {
    $('#game-name').focus();
    throw new Error('Enter the name of a game.');
  }
  if (form.tags.length > 8) throw new Error('A game can have up to 8 types.');
  return { form, name };
}

// `another` empties the form for the next one, because a whole shelf may follow.
async function addGame(another) {
  const id = groupId;
  const { form, name } = readGameForm();
  const known = gameCalled(name);
  if (known) throw new Error(`You already have ${known}.`);
  const box = $('#game-name');
  if (another) box.focus(); // iPhones only keep the keyboard open during the tap.
  try {
    await saveToGroup('add-game', 'POST', { game: name, tags: form.tags, owners: form.owners, lowestWins: form.lowest });
  } catch (error) {
    await catchUp(); // The reply may be all that got lost.
    if (!isOpen(id) || !group) return;
    if (!gamesOf(group).some(game => same(game.name) === same(name))) throw error;
  }
  if (!isOpen(id) || !group) return;
  if (isFilling(form)) {
    if (another) {
      const next = box.value.trim() === name ? '' : box.value; // They may be typing it already.
      fillGameForm('', form.owners); // One shelf often has one owner.
      asSaved.set($('#games'), filledIn($('#games')));
      box.value = next;
    } else showGames();
  }
  toast(`${name} is on the list.`);
}

async function saveGame() {
  const id = groupId;
  const { form, name: to } = readGameForm();
  const { game: from, before, sent } = form;
  const taken = same(to) !== same(from) && gamesOf(group).find(({ name }) => same(name) === same(to));
  if (taken) throw new Error(`You already have ${taken.name}. Pick another name.`);
  // Only what they changed, so what a friend changed meanwhile stays. If a reply gets lost, the next try has to say it all again, or take it back.
  sent.tags ||= JSON.stringify(form.tags) !== JSON.stringify(before.tags);
  sent.lowest ||= form.lowest !== before.lowest;
  const add = form.owners.filter(name => !before.owners.includes(name) || sent.owners.includes(name));
  const remove = [...new Set([...before.owners, ...sent.owners])].filter(name => !form.owners.includes(name));
  sent.owners = [...add, ...remove];
  if (to === from && !sent.tags && !sent.lowest && !sent.owners.length) return showGame(from);
  const known = name => gamesOf(group).some(game => game.name === name);
  const filtered = same($('#game-filter').value) === same(from);
  try {
    await saveToGroup('edit-game', 'POST', { from, to, add, remove, ...(sent.tags ? { tags: form.tags } : {}), ...(sent.lowest ? { lowestWins: form.lowest } : {}) });
  } catch (error) {
    // The reply may be all that got lost, or a friend was quicker, so look before saying anything.
    const current = await catchUp();
    if (!isOpen(id) || !group) return;
    if (!current || known(from) || !known(to)) {
      if (isFilling(form)) throw error;
      toast(`Your changes to ${from} may not have been saved.`);
      return;
    }
  }
  if (!isOpen(id) || !group) return;
  if (to !== from) {
    // What they had picked by its old name is still picked.
    if (filtered && !$('#game-filter').value) {
      $('#game-filter').value = to;
      renderRace();
      renderNights();
    }
    renameOnTable(from, to);
  }
  if (isFilling(form)) showGame(to);
  toast(to === from ? `${to} is up to date.` : `${from} is now ${to}.`);
}

// ---------- Players ----------

function renderPlayers() {
  const focused = [...$('#player-list').children].findIndex(item => item.contains(document.activeElement));
  const players = playersOf(group).sort((a, b) => a.name.localeCompare(b.name));
  $('#players-hint').textContent = players.length ? 'Tap someone to see how they do.' : 'Nobody here yet.';
  $('#player-list').replaceChildren(...players.map(player => {
    const item = element('li');
    const button = element('button');
    button.type = 'button';
    button.append(piece(player.name), element('strong', '', player.name), element('span', '', player.plays ? count(player.plays, 'game') : 'No games yet'));
    button.addEventListener('click', () => showPlayer(player.name));
    item.append(button);
    return item;
  }));
  $('#player-list').children[focused]?.firstChild.focus();
}

function showPlayers() {
  $('#add-person-name').value = '';
  $('#players-error').textContent = '';
  release($('#add-person'));
  renderPlayers();
  showPart('#players-all', '#players-title');
}

// Puts people on the list before they've played, so they're ready to pick when they do.
async function addPeople() {
  const id = groupId;
  const box = $('#add-person-name');
  const typed = namesIn(box);
  if (!typed.length) return box.focus();
  $('#players-error').textContent = '';
  const names = [...new Map(typed.map(name => [same(name), name])).values()].filter(name => !playerCalled(name));
  if (!names.length) {
    const known = [...new Set(typed.map(playerCalled))];
    if (known.length === 1) showPlayer(known[0]);
    else box.value = '';
    return toast(`You already have ${list(known)}.`);
  }
  // Ready for the next one straight away. iPhones only keep the keyboard open during the tap.
  const before = box.value;
  box.value = '';
  box.focus();
  try {
    await saveToGroup('add-players', 'POST', { names });
  } catch (error) {
    if (!box.value) box.value = before;
    throw error;
  }
  if (!isOpen(id) || !group) return;
  toast(`${list(names)} ${names.length === 1 ? 'is' : 'are'} on the list.`);
}

// Only for someone who hasn't played: the others are on the list because of their games.
async function removePerson() {
  const id = groupId;
  const { name } = openPlayer;
  await saveToGroup('remove-player', 'POST', { name });
  if (!isOpen(id) || !group) return;
  const stays = playerCalled(name); // A friend was quicker.
  if ($('#players').open && !$('#player-page').hidden && openPlayer.name === name) showPlayer(name);
  toast(stays ? `${name} just played, so they stay.` : `${name} is off the list.`);
}

function showPlayer(name) {
  const player = playersOf(group).find(entry => same(entry.name) === same(name));
  if (!player) return showPlayers(); // A friend gave them another name, or took them off.
  openPlayer = player;
  $('#player-piece').replaceChildren(piece(player.name));
  $('#player-name-title').textContent = player.name;
  $('#player-page-error').textContent = '';
  release($('#player-remove'));
  renderPlayerWords(player);
  renderResults(player);
  showPart('#player-page', '#player-name-title');
}

// How they do. There's nothing to show until they've played.
function renderResults(player) {
  $('#web').hidden = $('#progress').hidden = !player.plays;
  $('#player-remove').hidden = player.plays > 0;
  if (!player.plays) {
    $('#web-title').hidden = true;
    return;
  }
  renderWeb(player.name);
  const theirs = group.plays.filter(play => play.players.some(other => same(other) === same(player.name)));
  const games = gamesPlayed(theirs).map(({ name: game }) => game);
  $('#progress-game').replaceChildren(...games.map(choice));
  $('#progress-game').value = games.find(game => resultsIn(group.plays, player.name, game).length) || games[0]; // Opens on a game with a line to show.
  renderProgress();
}

function renderPlayerWords(player) {
  // The race may be showing less, such as one month or one type of game.
  $('#player-wins').textContent = !player.plays ? 'No games yet.' : `${count(player.wins, 'win')} in ${count(player.plays, 'game')}, all time${$('#game-filter').value ? ' and every game' : $('#tag').value ? ' and every type' : ''}`;
  const some = games => list(games.length > 4 ? [...games.slice(0, 3), `${games.length - 3} more`] : games);
  const seasons = trophiesWon().get(same(player.name)) || [];
  $('#player-seasons').hidden = !seasons.length;
  $('#player-seasons').textContent = `Won the season: ${list(seasons)}`;
  const titles = titlesOf(group.plays, player.name);
  $('#player-titles').hidden = !titles.length;
  $('#player-titles').textContent = `Champion of ${some(titles)}`;
  // Taking them off the list clears this too, so say it where they can.
  const owned = player.plays ? [] : ownedGames(group, player.name);
  $('#player-owns').hidden = !owned.length;
  $('#player-owns').textContent = `Owns ${some(owned)}.${watching() ? '' : ' Taking them off the list clears that too.'}`;
  const { plays, average } = averagePlace(group.plays, player.name);
  $('#player-average').hidden = !plays;
  $('#player-average').textContent = `Average place ${average.toFixed(1)}, from ${count(plays, 'game')}`;
}

// Keeps the list and the player who's open up to date, unless a friend gave them another name.
function refreshPlayers() {
  if (!$('#players').open) return;
  if (!$('#players-all').hidden) renderPlayers();
  if (!$('#player-form').hidden) renderEditPiece();
  if ($('#player-page').hidden) return;
  const player = playersOf(group).find(({ name }) => same(name) === same(openPlayer.name));
  if (!player) return;
  renderPlayerWords(player);
  if (!player.plays || $('#progress').hidden) return renderResults(player); // Their first game came in, or their last one went.
  renderWeb(player.name);
  renderProgress();
}

const WEB_SPOKES = 8;

// The spider web: one spoke per type of game, and the further out, the more often they win it.
function renderWeb(name) {
  const all = winsByTag(group, name);
  const types = all.slice(0, WEB_SPOKES).sort((a, b) => a.tag.localeCompare(b.tag));
  $('#web-title').hidden = !types.length;
  if (!types.length) {
    $('#web').replaceChildren(element('p', 'web-hint', watching() ? `Nobody has said what type each game is, so there’s nothing to compare yet.` : `Say what type each game is, under Games, to see what ${name} is good at.`));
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

// How wide a chart label is, or a name in the Rivals table.
function widthOf(words) {
  ruler.font = '800 14px Nunito, system-ui, sans-serif'; // As in .web text and .rival-grid.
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

// A line through their latest results in one game. Up is always better.
function renderProgress() {
  const { name } = openPlayer;
  const game = $('#progress-game').value;
  const results = resultsIn(group.plays, name, game);
  if (!results.length) {
    const played = group.plays.some(play => same(play.game) === same(game) && play.players.some(player => same(player) === same(name)));
    if (!played) return showPlayer(name); // A friend removed the game or renamed them since the menu was made.
    $('#progress-by').hidden = true;
    $('#progress-chart').replaceChildren();
    $('#progress-note').textContent = `Nothing to draw for ${game} yet. Add everyone’s scores when you log it.`;
    return;
  }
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
  $('#progress-chart').replaceChildren(progressChart(shown, kind, kind === 'place' || lowestWins(group, game), `c${lookOf(name).color}`, tell));
}

function progressChart(results, kind, lowest, colour, tell) {
  const [right, top, bottom] = [326, 16, 134];
  const words = value => (kind === 'place' ? ordinal(value) : value.toLocaleString('en'));
  const values = results.map(result => result[kind]);
  let [best, worst] = kind === 'place' ? [1, Math.max(...results.map(({ players }) => players))] : [Math.max(...values), Math.min(...values)];
  if (kind === 'score' && lowest) [best, worst] = [worst, best];
  if (best === worst) [best, worst] = lowest ? [best - 1, worst + 1] : [best + 1, worst - 1];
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

// A step inside Edit.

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
  const owner = playersOf(group).find(({ name }) => same(name) !== same(openPlayer.name) && lookOf(name).color === newLook.color && lookOf(name).shape === newLook.shape);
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
  if (openPlayer.name === name && $('#players').open && !$('#piece-form').hidden) backToEdit();
}

// ---------- Changing a name ----------

function editPlayer() {
  const player = openPlayer;
  release($('#player-save'));
  $('#player-title').textContent = `Edit ${player.name}`;
  renderEditPiece();
  $('#player-name').value = player.name;
  $('#player-error').textContent = '';
  // Two people in the same game can't be one person, so only offer the others.
  const met = new Set([same(player.name), ...group.plays.filter(play => play.players.some(name => same(name) === same(player.name))).flatMap(play => play.players.map(same))]);
  const others = playersOf(group).filter(other => !met.has(same(other.name))).sort((a, b) => a.name.localeCompare(b.name));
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

const renderEditPiece = () => $('#player-repiece-now').replaceChildren(piece(openPlayer.name));

// From a step inside it, keeping a name they typed but haven't saved.
function backToEdit() {
  const player = playersOf(group).find(({ name }) => same(name) === same(openPlayer.name));
  if (!player) return showPlayers(); // A friend gave them another name, or took them off.
  const typed = $('#player-name').value;
  openPlayer = player;
  editPlayer();
  $('#player-name').value = typed;
}

function askToMerge(name) {
  twin = name;
  release($('#merge-yes'));
  $('#merge-title').textContent = `Is ${openPlayer.name} really ${name}?`;
  $('#merge-text').textContent = `${openPlayer.plays ? `${openPlayer.name}’s ${count(openPlayer.plays, 'game')}` : `Everything about ${openPlayer.name}`} will move to ${name}. This can’t be undone.`;
  $('#merge-error').textContent = '';
  showPart('#merge', '#merge-title');
}

async function savePlayer() {
  const to = $('#player-name').value.trim();
  const { name } = openPlayer;
  if (!to) throw new Error('Enter a name.');
  if (to === name) return showPlayer(name);
  const taken = same(to) !== same(name) && playersOf(group).find(person => same(person.name) === same(to));
  if (taken) return askToMerge(taken.name);
  await renamePlayer(name, to, false);
}

async function renamePlayer(from, to, merge) {
  const id = groupId;
  const before = group;
  const player = openPlayer;
  const wasMe = same(signature()) === same(from);
  const stillOpen = () => openPlayer === player && $('#players').open;
  const known = name => group.plays.some(play => play.players.includes(name)) || playersOf(group).some(other => other.name === name);
  let data;
  try {
    data = await request(`/api/groups/${encodeURIComponent(id)}/rename-player`, 'POST', { from, to, merge });
  } catch (error) {
    // The reply may be all that got lost, or a friend was quicker, so look before saying anything.
    const current = await catchUp();
    if (!isOpen(id) || !group) return;
    if (!current || known(from) || !known(to)) {
      if (stillOpen()) throw error;
      toast(`${from} may not have been changed to ${to}.`);
      return;
    }
  }
  if (!isOpen(id)) return;
  if (wasMe) rememberMe(to);
  if (!group) return openGroup(id);
  if (data && group === before) {
    group = data;
    render();
  } else if (data) await catchUp(); // Something else changed meanwhile, so this answer may be too old.
  if (stillOpen()) showPlayer(to);
  toast(merge ? `${from} is now part of ${to}.` : `${from} is now ${to}.`);
}

// ---------- Rivals ----------

// Says which games count, such as "This year, Party games" or "This year, Catan".
function viewInWords() {
  const from = $('#period-from').value;
  const to = $('#period-to').value;
  const dates = [from && `from ${dayName(from)}`, to && `up to ${dayName(to)}`].filter(Boolean).join(' ');
  const when = ($('#period').value === 'custom' && dates) || ($('#period').value === 'custom' ? 'all time' : seasonInView()?.name || $('#period').selectedOptions[0].textContent);
  const what = $('#game-filter').value || ($('#tag').value && `${$('#tag').value} games`);
  return `${when[0].toUpperCase()}${when.slice(1)}${what ? `, ${what}` : ''}`;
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
  if ($('#rivals').open) return;
  $('#rivals').showModal();
  $('#rivals-title').focus();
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
    ? `${count(together, 'game')} together. Last time was ${last.game}, ${onDay(last.date)}: ${summary(last)}.`
    : `${a} and ${b} haven’t played together.`;

  const names = standings(plays).map(({ name }) => name);
  // The roles are spelled out because Safari can forget them when a table is laid out as a grid.
  const gridPart = (tag, role, text) => {
    const node = element(tag, '', text);
    node.setAttribute('role', role);
    return node;
  };
  const head = gridPart('tr', 'row');
  head.append(gridPart('td', 'cell'), ...names.map(name => {
    const cell = gridPart('th', 'columnheader');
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
  // The text shrinks to fit the number of people and the longest result, such as 10–12.
  const longest = Math.max(3, ...[...met.values()].flatMap(results => [...results.values()].map(result => result.join('–').length)));
  $('#rival-grid').style.setProperty('--people', names.length);
  $('#rival-grid').style.setProperty('--longest', longest);
  // Room for the longest word, so a name only breaks at a space or a hyphen.
  $('#rival-grid').style.setProperty('--word', `${Math.ceil(Math.max(0, ...names.flatMap(name => (name.match(/[^\s-]+-?/g) ?? []).map(widthOf)))) + 1}px`);
  $('#rival-grid').replaceChildren(head, ...names.map(row => {
    const line = gridPart('tr', 'row');
    const label = gridPart('th', 'rowheader', row);
    label.scope = 'row';
    line.append(label, ...names.map(column => {
      const cell = gridPart('td', 'cell');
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
  $('#grid-hint').textContent = by === 'place' ? 'Read across. It counts who finished higher by points, or who won if some points are missing.' : 'Read across. It counts games one of them won and the other didn’t.';
}

// Picking the same person on both sides swaps them.
function pickRival(side) {
  const other = $(`#duel-${1 - side}`);
  if (other.value === $(`#duel-${side}`).value) other.value = duel[side];
  renderRivals();
}

// ---------- Recap ----------

// The games of this evening, whatever type or game the race is showing.
const tonightsPlays = () => group.plays.filter(play => eveningOf(group, play) === eveningAt());

const recapOfTonight = () => $('#recap-period').value === 'tonight';
const recapPlays = () => (recapOfTonight() ? tonightsPlays() : playsInView());

// Tonight, and the same periods as the race's, so changing one of those changes the other.
function fillRecapPeriods(tonight) {
  const only = element('option', '', 'tonight');
  only.value = 'tonight';
  $('#recap-period').replaceChildren(only, ...[...$('#period').children].filter(({ value }) => value !== 'settings').map(entry => entry.cloneNode(true)));
  for (const [here, there] of RECAP_PERIOD) $(here).value = $(there).value;
  if (tonight) $('#recap-period').value = 'tonight';
}

// Opens on tonight if they've played, unless it's about something else.
function openRecap(tonight = tonightsPlays().length > 0) {
  $('#recap-title').textContent = `${group.name} recap`;
  fillRecapPeriods(tonight);
  $('#recap-share').textContent = navigator.share ? 'Share it' : 'Copy it';
  renderRecap();
  arrive($('#recap'), '#recap', '#recap-title'); // It can follow the news of who won a season.
  $('#recap').showModal();
  $('#recap-title').focus();
}

const RECAP_PERIOD = [['#recap-period', '#period'], ['#recap-from', '#period-from'], ['#recap-to', '#period-to']];

function recapCount(plays) {
  if (recapOfTonight()) return plays.length ? `${count(plays.length, 'game')} played` : 'No games tonight yet.';
  const nights = new Set(plays.map(({ date }) => date)).size;
  return plays.length ? `${count(plays.length, 'game')} over ${count(nights, 'game night')}` : 'No games in this stretch.';
}

// With one game picked, it's no news which one was played most.
const awardsInView = plays => (recapOfTonight() ? nightAwards(group, plays, summary)
  : recapAwards(group, plays).filter(({ title }) => title !== 'Most played' || !$('#game-filter').value));

function renderRecap() {
  const plays = recapPlays();
  $('#recap-dates').hidden = $('#recap-period').value !== 'custom';
  $('#recap-count').textContent = `${recapCount(plays)}${filterInWords() && !recapOfTonight() ? ` (${filterInWords()} only)` : ''}`;
  $('#recap .actions').hidden = !plays.length;
  $('#recap-awards').replaceChildren(...awardsInView(plays).map(({ title, who, headline, words }) => {
    const best = ['Top of the table', 'Winner of the night'].includes(title);
    const item = element('li', best ? 'top' : '');
    const pieces = element('span', 'award-pieces');
    pieces.append(...(who.length ? who.map(name => piece(name, best ? 'on' : '')) : [die()]));
    const text = element('div');
    text.append(element('small', '', title), element('strong', '', headline), element('p', '', words));
    item.append(pieces, text);
    return item;
  }));
}

// Leaves out the group's link, because that would let whoever reads the recap change the games.
function recapInWords() {
  const plays = recapPlays();
  const awards = awardsInView(plays).map(({ emoji, title, headline, words }) => `${emoji} ${title}: ${headline}. ${words}`);
  return [`${group.name}: ${recapOfTonight() ? 'Tonight' : viewInWords()}`, recapCount(plays), '', ...awards].join('\n');
}

async function shareRecap() {
  const text = recapInWords();
  if (navigator.share) {
    try {
      await navigator.share({ text });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return; // They closed the share sheet.
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('Recap copied. Paste it to your friends!');
  } catch {
    toast('Couldn’t copy it. Try a screenshot instead.');
  }
}

// ---------- Picking a game ----------

// Who's here and what's on the table is remembered on this phone until tomorrow.
const tableKey = () => `boardmania.table.${groupId}`;

function savedTable() {
  const names = value => (Array.isArray(value) ? value.filter(name => typeof name === 'string') : []);
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(tableKey())); } catch { /* Then it starts empty. */ }
  if (saved?.day !== eveningAt()) saved = null;
  return { games: names(saved?.games), here: names(saved?.here), last: saved?.last, known: Array.isArray(saved?.known) ? saved.known : null };
}

function rememberTable() {
  knownGames = gamesOnList(group);
  try { localStorage.setItem(tableKey(), JSON.stringify({ day: eveningAt(), games: onTable, here: broughtBy, last: lastPlay(), known: knownGames })); } catch { /* Private browsing: they'll tap them again next time. */ }
}

// The rest stays as it was saved, so who was here isn't mistaken for who's here now.
function renameOnTable(from, to) {
  const swap = games => games.map(game => (same(game) === same(from) ? to : game));
  onTable = swap(onTable);
  const saved = savedTable();
  if (!saved.games.length) return;
  const known = saved.known?.map(([name, play]) => [...swap([name]), play]);
  try { localStorage.setItem(tableKey(), JSON.stringify({ day: eveningAt(), ...saved, games: swap(saved.games), known })); } catch { /* The same as in rememberTable. */ }
}

// Puts these games on the table under the names they have now. Games that were added since stay out of `knownGames`.
function followNames(games, known) {
  onTable = currentNames(group, games, known);
  const names = known && currentNames(group, known.map(([name]) => name), known);
  knownGames = known && gamesOnList(group).filter(([name]) => names.includes(name));
}

// A friend may have renamed a game or taken it off the list while they were choosing.
function refreshTable() {
  if (!$('#picker').open) return;
  followNames(onTable, knownGames);
  const shown = [...$('#picker-chips').children].map(chip => chip.textContent);
  if (!$('#picker-form').hidden && String(shown) !== String(gamesToPick())) renderPicker();
}

const lastPlay = () => group.plays.at(-1)?.id ?? '';

function openPicker() {
  const saved = savedTable();
  followNames(saved.games, saved.known);
  broughtBy = saved.here;
  // What they said last counts until another game is logged. Then its players are the ones who are here.
  here = (saved.here.length && saved.last === lastPlay() ? saved.here : [...tonight()]).filter(playerCalled);
  picked = '';
  $('#picker-game').value = '';
  $('#picker-error').textContent = '';
  if (!tonightsVote()) {
    startPicking();
    catchUp(); // A friend may have changed the games, or started a vote.
    return;
  }
  showVote();
  pollVote(); // What's here may be a few seconds old.
}

function startPicking() {
  if (regulars().length) askWhosHere();
  else showGamesToPick(); // There's nobody to tick yet.
}

function askWhosHere() {
  $('#here-tiles').replaceChildren(...regulars().map(name => tile(name, piece(name), here.includes(same(name)), checked => {
    here = here.filter(other => other !== same(name));
    if (checked) here.push(same(name));
  })));
  showPart('#here-form', '#here-title');
}

// Ticks the games of whoever came and unticks those of whoever left. The rest stays as they had it.
function bringGames() {
  const gamesFrom = people => people.flatMap(name => ownedGames(group, name)).filter((game, index, all) => all.indexOf(game) === index);
  const has = (games, game) => games.some(other => same(other) === same(game));
  // A game that was added since is new, whoever owns it.
  const before = gamesFrom(broughtBy).filter(game => !knownGames || knownGames.some(([name]) => name === game));
  const now = gamesFrom(here);
  onTable = onTable.filter(game => !has(before, game) || has(now, game));
  onTable.push(...now.filter(game => !has(before, game) && !has(onTable, game)));
  broughtBy = here;
  rememberTable();
  showGamesToPick();
}

function skipWhosHere() {
  here = [];
  showGamesToPick();
}

function showGamesToPick() {
  const brought = here.some(name => ownedGames(group, name).length);
  $('#picker-words').textContent = brought ? 'These are the games you own between you. Tap to add or take off any.'
    : here.length ? 'Nobody here has a game to their name yet, so tap the ones you have with you.'
      : 'Tap the games you have with you and let the die choose.';
  release($('#picker-vote'));
  renderPicker();
  showPart('#picker-form', '#picker-title');
}

// Every game on the list, and then the ones they typed.
function gamesToPick() {
  const games = new Map();
  for (const game of [...gamesOf(group).map(({ name }) => name), ...onTable]) if (!games.has(same(game))) games.set(same(game), game);
  return [...games.values()];
}

function renderPicker() {
  $('#picker-chips').replaceChildren(...gamesToPick().map(game => {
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
  const known = gamesOf(group).find(({ name }) => same(name) === same(typed))?.name || typed;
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

// ---------- Voting on a game ----------

const MARKS = { want: 'Want', ok: 'OK', pass: 'Pass' };

// The vote that's on, or how it ended, until they've played the game that won. An older server doesn't send any.
function tonightsVote() {
  const { vote } = group;
  if (!vote || vote.winner === null) return vote || null;
  const played = (group.changes ?? []).some(({ play, kind, at }) => kind === 'logged' && at > vote.at && group.plays.some(({ id, game }) => id === play && same(game) === same(vote.games[vote.winner])));
  return played ? null : vote;
}

const myBallot = vote => vote.mine.find(({ name }) => same(name) === same(signature()));

// Which screen shows the vote now.
function voteScreen(vote) {
  if (vote.winner !== null) return '#vote-result';
  return watching() || (myBallot(vote) && !ballot.again) ? '#vote-wait' : '#vote-form';
}

async function startVote() {
  const id = groupId;
  addToTable();
  if (onTable.length < 2) throw new Error('Pick at least two games to vote on.');
  try {
    await saveToGroup('start-vote', 'POST', { games: onTable, ends: eveningEnd().toISOString() });
  } catch (error) {
    await catchUp(); // A friend may have been quicker, or only the reply got lost.
    if (!isOpen(id) || !group?.vote || group.vote.winner !== null) throw error;
  }
  if (isOpen(id) && group && $('#picker').open && !$('#picker-form').hidden) showVote();
}

function showVote() {
  const vote = tonightsVote();
  if (!vote) return startPicking();
  if (ballot.vote !== vote.id) ballot = { vote: vote.id, marks: vote.games.map(() => 'ok'), again: false };
  const screen = voteScreen(vote);
  for (const button of ['#vote-send', '#vote-count', '#vote-off-yes']) release($(button));
  for (const error of ['#vote-error', '#wait-error']) $(error).textContent = '';
  askToCallOff(false);
  if (screen === '#vote-form') renderBallot(vote);
  renderVote(vote);
  showPart(screen, `${screen}-title`);
}

function renderBallot(vote) {
  $('#ballot').replaceChildren(...vote.games.map((game, index) => {
    const row = element('fieldset');
    const choices = element('div', 'kinds');
    choices.append(...Object.entries(MARKS).map(([mark, words]) => {
      const label = element('label');
      const input = element('input');
      input.type = 'radio';
      input.name = `mark-${index}`;
      input.checked = ballot.marks[index] === mark;
      input.addEventListener('change', () => { ballot.marks[index] = mark; });
      label.append(input, element('span', '', words));
      return label;
    }));
    row.append(element('legend', '', game), choices);
    return row;
  }));
}

// Everything that can change while they're looking.
function renderVote(vote) {
  const voted = vote.voters.length ? `${list(vote.voters)} voted.` : 'Nobody has voted yet.';
  const me = signature();
  const elsewhere = me && !myBallot(vote) && vote.voters.some(name => same(name) === same(me));
  $('#vote-as').hidden = !me;
  $('#vote-as span').textContent = elsewhere ? `${me} already voted on another phone. This replaces it.` : `Voting as ${me}.`;
  $('#vote-voted').textContent = $('#wait-voted').textContent = voted;
  $('#wait-hint').hidden = !watching();
  $('#vote-count').hidden = !vote.voters.length;
  for (const box of ['#wait-tally', '#result-tally']) $(box).replaceChildren(...(vote.tally ? tallyRows(vote) : []));
  if (vote.winner === null) return;
  const { want, pass } = vote.tally[vote.winner];
  const owners = ownersOf(group, vote.games[vote.winner]);
  $('#vote-result-title').textContent = vote.games[vote.winner];
  $('#result-words').textContent = vote.rolled ? 'It was a tie, so the die decided.' : want ? `${want} wanted it${pass ? `, ${pass} passed` : ''}.` : 'Nobody had a favorite, and this one got the fewest passes.';
  $('#result-owners').hidden = !owners.length;
  $('#result-owners').textContent = `${ownedBy(owners)}.`;
}

// Best first.
function tallyRows({ games, tally }) {
  return games.map((game, index) => ({ game, ...tally[index] })).sort((a, b) => b.want - a.want || a.pass - b.pass).map(({ game, ...marks }) => {
    const item = element('li');
    const words = Object.entries(MARKS).filter(([mark]) => marks[mark]).map(([mark, name]) => `${marks[mark]} ${name}`).join(', ');
    item.append(element('strong', '', game), element('span', '', words));
    return item;
  });
}

const VOTE_SCREENS = ['#vote-form', '#vote-wait', '#vote-result'];
const voteShowing = () => $('#picker').open && VOTE_SCREENS.some(screen => !$(screen).hidden);

// Shows what friends did meanwhile, without touching what they're filling in.
function refreshVote() {
  const vote = tonightsVote();
  $('#vote-banner').hidden = !vote;
  if (vote) {
    const done = vote.winner !== null;
    const waiting = !done && !watching() && !myBallot(vote);
    $('#vote-banner strong').textContent = done ? `Tonight it’s ${vote.games[vote.winner]}` : waiting ? 'Vote on tonight’s game' : 'The vote is on';
    $('#vote-banner small').textContent = done ? 'It won the vote.' : vote.voters.length ? `${count(vote.voters.length, 'vote')} so far.` : 'Nobody has voted yet.';
  }
  if (!voteShowing()) return;
  if (!vote) {
    $('#picker').close();
    toast('That vote is over.');
  } else if (vote.id !== ballot.vote || $(voteScreen(vote)).hidden) showVote();
  else renderVote(vote);
}

async function sendVote() {
  const { vote } = ballot;
  if (!signature()) await new Promise(resolve => { askWhoIAm(resolve, regulars(), true); });
  const name = signature();
  if (!name || !group || group.vote?.id !== vote || !$('#picker').open) return; // A vote needs a name, so nobody votes twice.
  const changed = ballot.again;
  ballot.again = false; // So the reply shows how it's going.
  try {
    await saveToGroup('ballot', 'PUT', { vote, name, marks: ballot.marks });
    ballot.marks = ballot.marks.map(() => 'ok'); // Someone else may vote on this phone next.
  } catch (error) {
    ballot.again = changed;
    await catchUp(); // It may be over.
    throw error;
  }
}

function changeVote() {
  ballot.marks = [...myBallot(group.vote).marks];
  ballot.again = true;
  showVote();
}

function askToCallOff(asking) {
  $('#wait-actions').hidden = asking;
  $('#vote-off').hidden = !asking;
}

async function callOffVote() {
  const { id } = group.vote;
  $('#picker').close();
  await saveToGroup('end-vote', 'POST', { vote: id });
  toast('The vote is off.');
}

function logVoted() {
  const { vote } = group;
  const people = here.length ? here : vote.voters.filter(playerCalled).map(same);
  $('#picker').close();
  startLog(vote.games[vote.winner], people);
}

// Asks for news of the vote: often while they're looking at one, and now and then otherwise, because a friend may start one.
const VOTE_SECONDS = 4;
let quietTicks = 0;
let asking = false;

async function pollVote() {
  if (document.hidden || !group || asking) return;
  if ($('#picker').open && !voteShowing()) { // They're choosing from the games, so those have to be right too.
    asking = true;
    await catchUp();
    asking = false;
    return;
  }
  if (!voteShowing() && ++quietTicks < 4) return;
  quietTicks = 0;
  asking = true;
  const id = groupId;
  const before = group;
  try {
    const { vote } = await request(`/api/groups/${id}/vote`);
    // If something else changed meanwhile, this answer may be too old.
    if (groupId === id && group === before && JSON.stringify(vote) !== JSON.stringify(group.vote)) {
      group = { ...group, vote };
      refreshVote();
    }
  } catch { /* The next one may get through. */ }
  asking = false;
}

// ---------- The group's name ----------

function editGroupName() {
  release($('#rename-group-save'));
  $('#rename-group-name').value = group.name;
  $('#rename-group-error').textContent = '';
  showPart('#rename-group-form', '#rename-group-title');
}

async function saveGroupName() {
  const id = groupId;
  const name = $('#rename-group-name').value.trim();
  $('#rename-group-error').textContent = '';
  if (!name) throw new Error('Enter a group name.');
  if (name === group.name) return $('#rename-group').close();
  try {
    await saveToGroup('rename', 'POST', { name });
  } catch (error) {
    // The reply may be all that got lost, so look before saying anything.
    await catchUp();
    if (!isOpen(id) || !group) return;
    if (group.name !== name) throw error;
  }
  if (!isOpen(id) || !group) return;
  $('#rename-group').close();
  toast(`Your group is now ${group.name}.`);
}

// ---------- Invites ----------

function openInvite() {
  $('#invite-kinds input').checked = true;
  $('#invite-kinds').hidden = !group.viewKey; // An older server only has the one link.
  $('#invite-share').hidden = !navigator.share;
  showPart('#invite-link-part', '#invite-title');
  showInvite();
  catchUp().then(() => { if (group) showInvite(); }); // They may be about to share a link that was replaced.
}

function showInvite() {
  const watch = watching() || $('#invite-kinds input:checked').value === 'view';
  const key = watch && group.viewKey ? group.viewKey : groupId;
  $('#invite-link').value = `${location.origin}/?group=${encodeURIComponent(key)}`;
  $('#invite-link').scrollLeft = $('#invite-link').scrollWidth; // The end is what tells the two links apart.
  $('#invite-words').textContent = watch ? 'Anyone with this link can look around, but not change anything.' : 'Anyone with this link can see, add, change and remove games.';
  $('#invite-replace').hidden = watch || !group.viewKey;
}

// The link this phone replaced an old one with, until or unless the server says the old one is gone. It's kept for good,
// because losing it could lock everyone out, and so old bookmarks and tabs keep working here.
const newLinks = new Map(); // for when the browser won't keep it

function nextLink(id) {
  try { return localStorage.getItem(`boardmania.replaced.${id}`) || newLinks.get(id); } catch { return newLinks.get(id); }
}

function keepNextLink(id, key) {
  newLinks.set(id, key);
  try { localStorage.setItem(`boardmania.replaced.${id}`, key); } catch { /* Private browsing: it still counts until they close the page. */ }
}

function newestLink(id) {
  const next = nextLink(id);
  return next ? newestLink(next) : id;
}

// Whether this group is still on the page, also if it got a new link meanwhile.
const isOpen = id => newestLink(groupId) === newestLink(id);

// Everything this phone remembers about a group moves to its new link.
function movePhone(from, to) {
  try {
    const mine = myGroups();
    if (mine.some(entry => entry.id === from)) saveMyGroups(mine.filter(entry => entry.id !== to).map(entry => (entry.id === from ? { ...entry, id: to } : entry)));
    if (phoneKeys.has(from)) phoneKeys.set(to, phoneKeys.get(from));
    for (const kind of ['me', 'guest', 'table', 'phone', 'season']) {
      const value = localStorage.getItem(`boardmania.${kind}.${from}`);
      if (value !== null) localStorage.setItem(`boardmania.${kind}.${to}`, value);
      localStorage.removeItem(`boardmania.${kind}.${from}`);
    }
  } catch { /* Private browsing: there's nothing to move. */ }
}

function movePage(to) {
  movePhone(groupId, to);
  groupId = to;
  history.replaceState({}, '', `/?group=${to}`);
  remember();
}

async function replaceLink() {
  const id = groupId;
  // Trying again sends the same key, in case the first try did reach the server.
  const key = nextLink(id) || randomId(24);
  keepNextLink(id, key);
  try {
    const data = await request(`/api/groups/${id}/new-link`, 'POST', { key });
    if (groupId === id && group) {
      movePage(key);
      group = data;
      render();
    }
  } catch (error) {
    // The reply may be all that got lost, or they replaced it in another tab. Then the page has moved.
    if (!await catchUp() || groupId === id) throw error;
  }
  if (!isOpen(id)) return;
  if (!$('#invite').open) return toast('The link is replaced. Find the new one under Invite friends.');
  showPart('#invite-link-part', '#invite-title');
  showInvite();
  toast('Here’s the new link. The old one is gone.');
}

async function shareInvite() {
  try {
    await navigator.share({ title: `${group.name} on Boardmania`, url: $('#invite-link').value });
    $('#invite').close();
  } catch { /* They closed the share sheet. The link is still on screen. */ }
}

async function copyInvite() {
  try {
    await navigator.clipboard.writeText($('#invite-link').value);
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
$('#period').addEventListener('change', () => {
  if ($('#period').value !== 'settings') return renderRace();
  $('#period').value = periodShown;
  $('#period').blur(); // When the pop-up closes, the focus goes back here, and iPhones would open the menu again.
  editSeasons();
});
$('#season-lengths').addEventListener('change', showSeasonNow);
$('#seasons').addEventListener('close', () => $('#race-title').focus({ preventScroll: true }));
$('#seasons-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#seasons-save'), saveSeasons, problemIn('#seasons-error'));
});
$('#period-from').addEventListener('change', renderRace);
$('#period-to').addEventListener('change', renderRace);
$('#tag').addEventListener('change', () => { renderGameFilter(); renderRace(); renderNights(); });
$('#game-filter').addEventListener('change', () => { renderRace(); renderNights(); });
$('#nights-filter').addEventListener('click', () => { $('#tag').value = ''; $('#game-filter').value = ''; renderGameFilter(); renderRace(); renderNights(); $('#nights button')?.focus({ preventScroll: true }); });
$('#race-more').addEventListener('click', () => { wholeRace = !wholeRace; renderRace(); });
$('#nights-more').addEventListener('click', () => { nightsShown += NIGHTS_AT_A_TIME * 2; renderNights(); });

$('#open-log').addEventListener('click', () => startLog());
$('#open-scores').addEventListener('click', () => { showScores(true); $('#score-rows input').focus(); });
$('#open-note').addEventListener('click', () => { showNote(true); $('#note').focus(); });
$('#add-photos').addEventListener('click', () => $('#photo-files').click());
$('#photo-files').addEventListener('change', event => {
  const files = [...event.target.files];
  event.target.value = ''; // So the same photo can be picked again.
  busy($('#log-next'), async () => {
    const adding = draft;
    adding.shrinking = true;
    try { await addPhotos(files); } finally { adding.shrinking = false; }
  }, error => logError(error.message));
});
$('#photo-before').addEventListener('click', () => turnPhoto(-1));
$('#photo-next').addEventListener('click', () => turnPhoto(1));
$('#photo-strip').addEventListener('scroll', renderArrows);
// Tapping next to the picture goes back, like tapping outside any pop-up.
$('#photo-strip').addEventListener('click', ({ target, clientX, clientY }) => {
  if (!target.naturalWidth) return;
  const box = target.getBoundingClientRect();
  const scale = Math.min(box.width / target.naturalWidth, box.height / target.naturalHeight);
  const inside = Math.abs(clientX - box.left - box.width / 2) <= target.naturalWidth * scale / 2 && Math.abs(clientY - box.top - box.height / 2) <= target.naturalHeight * scale / 2;
  if (!inside) $('#photo').close();
});
$('#photo').addEventListener('keydown', event => {
  const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!by) return;
  event.preventDefault();
  turnPhoto(by);
});
$('#log-as-other').addEventListener('click', () => askWhoIAm(showSignature, peopleHere(), true));
visualViewport.addEventListener('resize', fitKeyboard);
visualViewport.addEventListener('scroll', fitKeyboard);
for (const kind of ['focusin', 'focusout']) document.addEventListener(kind, () => requestAnimationFrame(() => { fitKeyboard(); if (kind === 'focusin') showTyping(); }));
document.addEventListener('scroll', () => { if (!$('dialog[open]')) pageTop = scrollY; });
document.addEventListener('close', putPageBack, true);
// After a save that seemed to fail, show whether the game made it before they log it again.
$('#log').addEventListener('close', () => {
  if (draft.unsure) catchUp();
  for (const photo of draft.photos) if (photo.small) URL.revokeObjectURL(photo.url);
});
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

$('#leave-no').addEventListener('click', () => $('#leave').close());

$('#play-edit').addEventListener('click', event => busy(event.currentTarget, editPlay, error => { $('#play-error').textContent = error.message; }));
$('#play-remove').addEventListener('click', () => { askToRemove(true); $('#play-remove-no').focus(); });
$('#play-remove-no').addEventListener('click', () => { askToRemove(false); $('#play-remove').focus(); });
$('#play-remove-yes').addEventListener('click', event => busy(event.currentTarget, removePlay, error => { $('#play-error').textContent = error.message; }));

$('#play-note-edit').addEventListener('click', editPlayNote);
$('#play-note-text').addEventListener('input', keepUnsavedNote);
$('#play-note-cancel').addEventListener('click', () => {
  unsavedNotes.delete(openPlay.id);
  release($('#play-note-save'));
  showPlayNote();
  $('#play-note-edit').focus();
});
$('#play-note-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#play-note-save'), savePlayNote, problemIn('#play-note-error'));
});

$('#play-title').addEventListener('click', () => { $('#play').close(); showGame(openPlay.game); });

$('#open-rename').addEventListener('click', editGroupName);
$('#rename-group-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#rename-group-save'), saveGroupName, problemIn('#rename-group-error'));
});

$('#open-games').addEventListener('click', showGames);
$('#game-edit').addEventListener('click', editGame);
$('#add-game').addEventListener('click', newGame);
$('#game-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#game-save'), () => (gameForm.game ? saveGame() : addGame(false)), problemIn('#game-form-error'));
});
$('#game-another').addEventListener('click', () => busy($('#game-save'), () => addGame(true), problemIn('#game-form-error')));
$('#game-name').addEventListener('keydown', event => {
  // On a phone, Done only puts the keyboard away, because there's more to fill in under it.
  if (event.key !== 'Enter' || !matchMedia('(hover: none)').matches) return;
  event.preventDefault();
  event.target.blur();
});
$('#game-remove').addEventListener('click', event => busy(event.currentTarget, removeGame, problemIn('#game-error')));
$('#stars-other').addEventListener('click', () => askWhoIAm(renderStars));

$('#open-players').addEventListener('click', showPlayers);
$('#players').addEventListener('close', () => {
  // A new name redraws the race, so the button that opened this may be gone. Then go to the new one.
  const at = document.activeElement;
  if (!group || (at !== document.body && !$('#players').contains(at))) return;
  const lane = [...$('#race').querySelectorAll('.lane button')].find(button => button.querySelector('strong').textContent === openPlayer?.name);
  (lane || $('#open-players')).focus({ preventScroll: true });
});
$('#progress-game').addEventListener('change', renderProgress);
$('#progress-by').addEventListener('change', renderProgress);
$('#player-repiece').addEventListener('click', choosePiece);
$('#piece-form').addEventListener('submit', event => {
  event.preventDefault();
  if ($('#piece-save').hidden) return; // Enter still submits when the button is gone.
  busy($('#piece-save'), savePiece, problemIn('#piece-error'));
});
for (const button of ['#player-piece', '#player-edit']) $(button).addEventListener('click', editPlayer);
$('#player-remove').addEventListener('click', event => busy(event.currentTarget, removePerson, problemIn('#player-page-error')));
$('#add-person-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#add-person'), addPeople, problemIn('#players-error'));
});
$('#player-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#player-save'), savePlayer, error => { $('#player-error').textContent = error.message; });
});
$('#merge-yes').addEventListener('click', event => busy(event.currentTarget, () => renamePlayer(openPlayer.name, twin, true), error => { $('#merge-error').textContent = error.message; }));
$('#merge-no').addEventListener('click', backToEdit);

$('#open-rivals').addEventListener('click', showRivals);
$('#rivals-by').addEventListener('change', renderRivals);
for (const side of [0, 1]) $(`#duel-${side}`).addEventListener('change', () => pickRival(side));

$('#open-picker').addEventListener('click', openPicker);
$('#picker-add').addEventListener('click', () => { addToTable(); $('#picker-game').focus(); });
$('#picker-game').addEventListener('keydown', event => { if (event.key === 'Enter' && addToTable()) event.preventDefault(); });
$('#picker-form').addEventListener('submit', event => { event.preventDefault(); rollForGame(); });
$('#picked-again').addEventListener('click', rollForGame);
$('#picked-play').addEventListener('click', () => { $('#picker').close(); startLog(picked, here); });
$('#here-form').addEventListener('submit', event => { event.preventDefault(); bringGames(); });
$('#here-skip').addEventListener('click', skipWhosHere);
$('#picker-vote').addEventListener('click', event => busy(event.currentTarget, startVote, problemIn('#picker-error')));
$('#vote-banner').addEventListener('click', openPicker);
$('#vote-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('#vote-send'), sendVote, problemIn('#vote-error'));
});
$('#vote-other').addEventListener('click', () => askWhoIAm(() => { if (group) refreshVote(); }, regulars(), true));
$('#wait-other').addEventListener('click', () => askWhoIAm(() => { if (group) refreshVote(); }, regulars(), true));
$('#vote-count').addEventListener('click', event => busy(event.currentTarget, () => saveToGroup('count-votes', 'POST', { vote: group.vote.id }), problemIn('#wait-error')));
$('#vote-change').addEventListener('click', changeVote);
$('#vote-off-ask').addEventListener('click', () => { askToCallOff(true); $('#vote-off-no').focus(); });
$('#vote-off-no').addEventListener('click', () => { askToCallOff(false); $('#vote-off-ask').focus(); });
$('#vote-off-yes').addEventListener('click', event => busy(event.currentTarget, callOffVote, problemIn('#wait-error')));
$('#result-log').addEventListener('click', logVoted);
$('#result-again').addEventListener('click', startPicking);

$('#open-recap').addEventListener('click', () => openRecap());
$('#recap-share').addEventListener('click', shareRecap);
for (const [here, there] of RECAP_PERIOD) $(here).addEventListener('change', () => {
  if (!recapOfTonight()) { // The race doesn't go by the evening.
    $(there).value = $(here).value;
    renderRace();
  }
  renderRecap();
});

$('#open-invite').addEventListener('click', openInvite);
$('#invite-share').addEventListener('click', shareInvite);
$('#invite-copy').addEventListener('click', copyInvite);
$('#invite-kinds').addEventListener('change', showInvite);
$('#invite-replace').addEventListener('click', () => {
  release($('#replace-yes'));
  $('#replace-error').textContent = '';
  showPart('#replace-part', '#replace-title');
});
$('#replace-no').addEventListener('click', () => showPart('#invite-link-part', '#invite-title'));
$('#replace-yes').addEventListener('click', event => busy(event.currentTarget, replaceLink, problemIn('#replace-error')));

$('#season-over-next').addEventListener('click', () => $('#season-over').close());

document.addEventListener('visibilitychange', async () => { if (await catchUp()) announceSeason(); });
window.addEventListener('online', catchUp);
setInterval(pollVote, VOTE_SECONDS * 1000);
setInterval(() => { if (group && drawnOn !== localDate()) render(); }, 60000); // Midnight passed with the page open.
window.addEventListener('popstate', route);
route();
