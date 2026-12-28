// ACC Bonspiel Manager backend. A web app bound to the Google Sheet that holds the data.
// GET returns the live draw; POST takes {action, pin, ...} and returns the live draw.
// Schedules are built in the browser (docs/js/bonspiel.js). The only bonspiel rule here is source filling.
// PINs live in Script Properties: ADMIN_PIN (draw setup) and SCORE_PIN (score entry).

var TABS = {
  Draws: ['id', 'name', 'date', 'ends', 'minutes', 'startedAt', 'leftMs', 'showTimer', 'bonspielId', 'startsAt', 'teamsFrom', 'scoring'],
  Games: ['drawId', 'sheet', 'team1', 'logo1', 'team2', 'logo2', 'stone1', 'hammer', 'ends', 'final',
    'gameId', 'team1Id', 'team2Id', 'phase', 'bracket', 'source1', 'source2', 'moved'],
  Logos: ['id', 'name', 'data', 'archived'],
  Bonspiels: ['id', 'name', 'startDate', 'format', 'settings', 'status', 'archived', 'ccmEvent'],
  Teams: ['id', 'bonspielId', 'name', 'skip', 'third', 'second', 'lead', 'club', 'logo', 'seed', 'pool', 'standing'],
  // Players hold email addresses, so they are only read with the admin PIN and never in the public bonspiel read.
  Players: ['id', 'bonspielId', 'ccmId', 'name', 'email', 'status', 'drawTime', 'notes', 'positions', 'group']
};
var POSITIONS = ['skip', 'vice', 'second', 'lead'];
var CACHE_KEY = 'live-draw';
var CACHE_VERSION = 'bonspiel-version';
var BONSPIEL_CACHE_SECONDS = 30;
var FORMATS = ['pools', 'fixed', 'single', 'double'];
var MAX_TEAMS = 16;
var SHEETS = 4;
var MAX_LOGO_CHARS = 45000; // A Sheet cell holds 50,000 characters.
// Wrong PINs allowed within PIN_LOCK_SECONDS of the last one, before every PIN is refused until that time passes.
// As in the 50/50 app, so guessing a 4-digit PIN takes days.
var MAX_PIN_FAILURES = 10;
var PIN_LOCK_SECONDS = 15 * 60;
// Who is emailed when a lockout starts. The LOCKOUT_EMAIL script property can name someone else.
var LOCKOUT_EMAIL = 'clubmgr@almontecurling.ca';
var STANDING_FIELDS = ['played', 'won', 'tied', 'lost', 'endsWon', 'scored', 'dtb', 'points', 'diff'];
var SPIN_MAX_MS = 30 * 60000; // The wheels leave the TV by themselves if the admin page goes away.

var ACTIONS = {
  login: { role: 'score', fn: function () { return {}; }, noLock: true },
  // These log in to the club admin site, which takes several seconds, so they run without the lock that score
  // entry waits on. importPlayers downloads first (fetch), then writes under the lock.
  ccmEvents: { role: 'admin', fn: ccmEvents, noLock: true },
  players: { role: 'admin', fn: listPlayers, noLock: true },
  importPlayers: { role: 'admin', fn: importPlayers, fetch: fetchPlayers },
  savePlayer: { role: 'admin', fn: savePlayer },
  deletePlayer: { role: 'admin', fn: deletePlayer },
  timer: { role: 'score', fn: timerAction },
  setEnd: { role: 'score', fn: setEnd },
  swapHammer: { role: 'score', fn: swapHammer },
  setFinal: { role: 'score', fn: setFinal },
  moveTeams: { role: 'score', fn: moveTeams },
  undoMove: { role: 'score', fn: undoMove },
  finishDraw: { role: 'score', fn: finishDraw },
  saveDraw: { role: 'admin', fn: saveDraw },
  deleteDraw: { role: 'admin', fn: deleteDraw },
  goLive: { role: 'admin', fn: goLive },
  stopLive: { role: 'admin', fn: stopLive },
  setTvView: { role: 'admin', fn: setTvView },
  openSpin: { role: 'admin', fn: openSpin },
  spinWheels: { role: 'admin', fn: spinWheels },
  closeSpin: { role: 'admin', fn: closeSpin },
  saveLogo: { role: 'admin', fn: saveLogo },
  renameLogo: { role: 'admin', fn: renameLogo },
  deleteLogo: { role: 'admin', fn: deleteLogo },
  archiveLogo: { role: 'admin', fn: archiveLogo },
  saveBonspiel: { role: 'admin', fn: saveBonspiel },
  deleteBonspiel: { role: 'admin', fn: deleteBonspiel },
  archiveBonspiel: { role: 'admin', fn: archiveBonspiel },
  saveTeam: { role: 'admin', fn: saveTeam },
  addTeams: { role: 'admin', fn: addTeams },
  deleteTeam: { role: 'admin', fn: deleteTeam },
  saveSeeding: { role: 'admin', fn: saveSeeding },
  saveStandings: { role: 'admin', fn: saveStandings },
  resetResults: { role: 'admin', fn: resetResults },
  resetDrawResults: { role: 'admin', fn: resetDrawResults },
  saveSchedule: { role: 'admin', fn: saveSchedule },
  deleteSchedule: { role: 'admin', fn: deleteSchedule },
  seedPlayoffs: { role: 'admin', fn: seedPlayoffs },
  seedRound: { role: 'admin', fn: seedRound }
};

// Run once from the editor to create the tabs.
function setup() {
  var book = SpreadsheetApp.getActive();
  Object.keys(TABS).forEach(function (name) {
    var sheet = book.getSheetByName(name) || book.insertSheet(name);
    sheet.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]);
    sheet.setFrozenRows(1);
  });
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  return respond(function () {
    if (params.action === 'logos') return { logos: readTab('Logos').map(toLogo) };
    if (params.action === 'draws') return { draws: allDraws(), liveId: liveId() };
    if (params.action === 'bonspiels') return { bonspiels: readTab('Bonspiels').map(toBonspiel) };
    if (params.action === 'bonspiel') return cachedBonspiel(params.id);
    return {};
  });
}

function doPost(e) {
  var began = Date.now();
  var body = {};
  return respond(function () {
    body = JSON.parse(e.postData.contents);
    var action = ACTIONS[body.action];
    if (!action) throw new Error('Unknown action');
    var role = checkPin(body.pin, action.role, body.action);
    if (action.noLock) {
      var read = action.fn(body) || {};
      read.role = role;
      return read;
    }
    var fetched = action.fetch ? action.fetch(body) : null;
    var lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      var result = action.fn(body, fetched) || {};
      cacheLive(buildLive());
      expireBonspiels();
      return result;
    } finally {
      lock.releaseLock();
    }
  }, function (out) { logSave(body, began, out); });
}

// One line per save in the Executions page logs. Saves come from people's phones. sentAt is when the phone
// sent it, on the server's clock as the phone last learned it, so a big gap means the request was slow to
// reach Google (phone network or Google's front end), not slow to run. Failed saves are logged too, since
// the error otherwise only goes back to the phone.
function logSave(body, began, out) {
  var line = (body.action || 'unknown') + (body.op ? ' ' + body.op : '');
  var lag = Number(body.sentAt) ? (began - Number(body.sentAt)) / 1000 : null;
  if (lag !== null) line += ', sent ' + lag.toFixed(1) + ' s before the script started';
  line += ', ran ' + ((Date.now() - began) / 1000).toFixed(1) + ' s';
  if (!out.ok) line += ', refused: ' + out.error;
  if (!out.ok || lag > 10) console.warn(line); else console.log(line);
}

function respond(work, done) {
  var out;
  try {
    out = work();
    out.ok = true;
    var live = liveState();
    out.draw = live.draw;
    out.tv = live.tv || '';
    out.spin = live.spin || null;
  } catch (err) {
    out = { ok: false, error: err.message };
  }
  out.now = Date.now();
  if (done) done(out);
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// Tells the club manager a lockout has started, once per lockout. A failed email never stops the request.
function emailLockout(actionName) {
  var when = Utilities.formatDate(new Date(), 'America/Toronto', "EEEE, MMMM d 'at' h:mm a");
  try {
    MailApp.sendEmail({
      to: PropertiesService.getScriptProperties().getProperty('LOCKOUT_EMAIL') || LOCKOUT_EMAIL,
      subject: 'ACC Bonspiel Manager: PIN locked after ' + MAX_PIN_FAILURES + ' wrong PINs',
      body: 'The Bonspiel Manager had ' + MAX_PIN_FAILURES + ' wrong PINs in a row, the last on ' + when +
        (actionName ? ' (trying "' + actionName + '")' : '') + '.\n\n' +
        'Every PIN, including the right ones, is now refused for 15 minutes after the last wrong one. ' +
        'Organisers and scorers are locked out too.\n\n' +
        'If it was someone at the club mistyping, it clears by itself, or open the Apps Script project, choose ' +
        'clearPinLockout and click Run to lift it now.\n\n' +
        'If someone may be guessing the PINs, change ADMIN_PIN and SCORE_PIN in Project Settings > Script properties, ' +
        'then tell the organisers and scorers the new ones.\n\n' +
        'Google does not say where the requests came from, so this email cannot say who it was.'
    });
  } catch (err) {
    console.error('Could not email the PIN lockout: ' + err.message);
  }
}

// Run once from the editor to approve sending email, and to check the lockout email arrives.
function testLockoutEmail() {
  emailLockout('a test from the editor');
  console.log('Sent a test lockout email to ' + (PropertiesService.getScriptProperties().getProperty('LOCKOUT_EMAIL') || LOCKOUT_EMAIL) + '.');
}

// Run from the editor to lift a PIN lockout straight away, for example when it happens during an event.
function clearPinLockout() {
  CacheService.getScriptCache().remove('pin-failures');
  console.log('PIN lockout cleared.');
}

function checkPin(pin, role, actionName) {
  var cache = CacheService.getScriptCache();
  var failures = Number(cache.get('pin-failures')) || 0;
  if (failures >= MAX_PIN_FAILURES) throw new Error('Too many wrong PINs. Try again in 15 minutes.');
  var props = PropertiesService.getScriptProperties();
  var adminPin = props.getProperty('ADMIN_PIN');
  var scorePin = props.getProperty('SCORE_PIN');
  pin = String(pin === undefined ? '' : pin);
  var held = pin && pin === adminPin ? 'admin' : pin && pin === scorePin ? 'score' : '';
  if (!held) {
    cache.put('pin-failures', String(failures + 1), PIN_LOCK_SECONDS);
    if (failures + 1 === MAX_PIN_FAILURES) emailLockout(actionName);
    Utilities.sleep(1000); // Slows down guessing.
  }
  if (!held || (role === 'admin' && held !== 'admin')) throw new Error('Wrong PIN');
  return held;
}

// ----- Sheet access. Every cell is stored as text so a team name is never run as a formula.

function readTab(name) {
  var sheet = SpreadsheetApp.getActive().getSheetByName(name);
  var columns = TABS[name];
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, columns.length).getValues().map(function (row, i) {
    var item = { _row: i + 2 };
    columns.forEach(function (column, c) { item[column] = row[c]; });
    return item;
  });
}

function writeRow(name, rowNumber, item) {
  var sheet = SpreadsheetApp.getActive().getSheetByName(name);
  var columns = TABS[name];
  if (rowNumber > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 50);
  sheet.getRange(rowNumber, 1, 1, columns.length)
    .setNumberFormat('@')
    .setValues([rowValues(columns, item)]);
}

function rowValues(columns, item) {
  return columns.map(function (column) { return item[column] === undefined ? '' : String(item[column]); });
}

function appendRow(name, item) {
  writeRow(name, SpreadsheetApp.getActive().getSheetByName(name).getLastRow() + 1, item);
}

// One write for the whole set, because a schedule is too many rows to send one at a time.
function appendRows(name, items) {
  if (!items.length) return;
  var sheet = SpreadsheetApp.getActive().getSheetByName(name);
  var columns = TABS[name];
  var first = sheet.getLastRow() + 1;
  var short = first + items.length - 1 - sheet.getMaxRows();
  if (short > 0) sheet.insertRowsAfter(sheet.getMaxRows(), short);
  sheet.getRange(first, 1, items.length, columns.length)
    .setNumberFormat('@')
    .setValues(items.map(function (item) { return rowValues(columns, item); }));
}

function deleteRows(name, rows) {
  var sheet = SpreadsheetApp.getActive().getSheetByName(name);
  rows.map(function (row) { return row._row; }).sort(function (a, b) { return b - a; })
    .forEach(function (rowNumber) { sheet.deleteRow(rowNumber); });
}

// ----- Reading draws

function toGame(row) {
  return {
    sheet: Number(row.sheet), team1: String(row.team1), logo1: String(row.logo1),
    team2: String(row.team2), logo2: String(row.logo2), stone: String(row.stone1),
    hammer: row.hammer === '' ? null : Number(row.hammer), ends: JSON.parse(row.ends || '[]'), final: String(row.final) === 'true',
    gameId: String(row.gameId), team1Id: String(row.team1Id), team2Id: String(row.team2Id),
    phase: String(row.phase), bracket: String(row.bracket), source1: String(row.source1), source2: String(row.source2),
    moved: movedOf(row)
  };
}

function toDraw(row, games) {
  return {
    id: String(row.id), name: String(row.name), date: String(row.date), ends: Number(row.ends),
    minutes: Number(row.minutes), startedAt: Number(row.startedAt), leftMs: Number(row.leftMs),
    showTimer: String(row.showTimer) !== 'false', // Draws saved before this setting existed are blank.
    bonspielId: String(row.bonspielId), startsAt: String(row.startsAt), teamsFrom: String(row.teamsFrom),
    scoring: row.scoring ? JSON.parse(row.scoring) : null, // An ad-hoc draw's points for its results table.
    games: games.filter(function (game) { return String(game.drawId) === String(row.id); })
      .map(toGame).sort(function (a, b) { return a.sheet - b.sheet; })
  };
}

function allDraws() {
  var games = readTab('Games');
  return readTab('Draws').map(function (row) { return toDraw(row, games); });
}

function liveId() {
  return PropertiesService.getScriptProperties().getProperty('LIVE_DRAW') || '';
}

function buildLive() {
  var id = liveId();
  var row = readTab('Draws').filter(function (draw) { return String(draw.id) === id; })[0];
  if (!row) return null;
  var draw = toDraw(row, readTab('Games'));
  var bonspielId = draw.bonspielId || draw.teamsFrom;
  var bonspiel = bonspielId && readTab('Bonspiels').filter(function (item) { return String(item.id) === bonspielId; })[0];
  if (bonspiel) draw.bonspielName = String(bonspiel.name);
  return draw;
}

function liveState() {
  var hit = CacheService.getScriptCache().get(CACHE_KEY);
  return hit ? JSON.parse(hit) : cacheLive(buildLive());
}

function cacheLive(draw) {
  var state = { draw: draw, tv: tvBonspiel(), spin: tvSpin() };
  CacheService.getScriptCache().put(CACHE_KEY, JSON.stringify(state), 60);
  return state;
}

function findDraw(id) {
  var row = readTab('Draws').filter(function (draw) { return String(draw.id) === String(id); })[0];
  if (!row) throw new Error('That draw no longer exists');
  return row;
}

function findGame(drawId, sheet) {
  var row = readTab('Games').filter(function (game) {
    return String(game.drawId) === String(drawId) && Number(game.sheet) === Number(sheet);
  })[0];
  if (!row) throw new Error('That game no longer exists');
  return row;
}

// ----- Admin actions

function cleanText(value, limit) {
  return String(value === undefined || value === null ? '' : value).trim().slice(0, limit);
}

function saveDraw(body) {
  var draw = body.draw;
  var minutes = Math.min(Math.max(Number(draw.minutes) || 95, 1), 600);
  var row = draw.id ? findDraw(draw.id) : null;
  var item = row || { id: Utilities.getUuid().slice(0, 8), startedAt: 0, leftMs: minutes * 60000 };
  var timerWasShown = Boolean(row) && String(row.showTimer) !== 'false';
  if (row && !Number(row.startedAt) && Number(row.leftMs) === Number(row.minutes) * 60000) item.leftMs = minutes * 60000;
  item.name = cleanText(draw.name, 60) || 'Draw';
  item.date = cleanText(draw.date, 10);
  item.ends = Math.min(Math.max(Number(draw.ends) || 8, 1), 12);
  item.minutes = minutes;
  item.showTimer = draw.showTimer !== false;
  if (draw.startsAt !== undefined) item.startsAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(draw.startsAt) ? draw.startsAt : '';
  // A scheduled draw already belongs to its bonspiel, so only a hand-made draw can be linked to one.
  item.teamsFrom = item.bonspielId ? '' : cleanText(draw.teamsFrom, 8);
  if (item.teamsFrom) findBonspiel(item.teamsFrom);
  // A draw in a bonspiel scores by the bonspiel's settings; an ad-hoc draw has its own.
  item.scoring = item.bonspielId || item.teamsFrom ? '' : JSON.stringify(cleanScoring(draw.scoring));
  if (row) writeRow('Draws', row._row, item); else appendRow('Draws', item);
  if (timerWasShown && !item.showTimer) syncDrawClock(item, 'reset'); // Hiding the timer takes it off the rink clock.

  var existing = readTab('Games').filter(function (game) { return String(game.drawId) === String(item.id); });
  for (var sheet = 1; sheet <= 4; sheet++) {
    var game = (draw.games || []).filter(function (g) { return Number(g.sheet) === sheet; })[0] || {};
    var current = existing.filter(function (g) { return Number(g.sheet) === sheet; })[0];
    var next = current || { drawId: item.id, sheet: sheet, ends: '[]', final: false };
    // A bonspiel game gets its teams from the schedule, and its standings follow them by id.
    if (!next.gameId) {
      next.team1 = cleanText(game.team1, 40);
      next.team2 = cleanText(game.team2, 40);
      next.logo1 = cleanText(game.logo1, 40);
      next.logo2 = cleanText(game.logo2, 40);
    }
    // Either can be left unchosen until the wheels or the scorer decide.
    next.stone1 = ['red', 'blue'].indexOf(game.stone) >= 0 ? game.stone : '';
    next.hammer = game.hammer === 0 || game.hammer === 1 ? game.hammer : '';
    if (current) writeRow('Games', current._row, next); else appendRow('Games', next);
  }
  // Only the very first draw goes live by itself, so a draw taken off live stays off when one is edited.
  if (!row && readTab('Draws').length === 1) PropertiesService.getScriptProperties().setProperty('LIVE_DRAW', item.id);
  return { id: item.id };
}

function deleteDraw(body) {
  var draw = findDraw(body.id);
  if (draw.bonspielId) throw new Error('This draw belongs to a bonspiel. Change it on the bonspiel page.');
  // A hand-made draw linked to an archived bonspiel holds that bonspiel's results.
  var linked = draw.teamsFrom && readTab('Bonspiels').filter(function (row) { return String(row.id) === String(draw.teamsFrom); })[0];
  if (linked && String(linked.archived) === 'true') throw new Error('This draw holds results for an archived bonspiel. Unarchive the bonspiel to delete it.');
  deleteRows('Games', readTab('Games').filter(function (g) { return String(g.drawId) === String(body.id); }));
  deleteRows('Draws', readTab('Draws').filter(function (d) { return String(d.id) === String(body.id); }));
  if (liveId() === String(body.id)) PropertiesService.getScriptProperties().deleteProperty('LIVE_DRAW');
  if (tvBonspiel() === 'draw:' + body.id) setTvView({});
}

function goLive(body) {
  findDraw(body.id);
  PropertiesService.getScriptProperties().setProperty('LIVE_DRAW', String(body.id));
}

function stopLive() {
  PropertiesService.getScriptProperties().deleteProperty('LIVE_DRAW');
}

// What the TV shows over the scoreboard: a bonspiel id for its public page, 'standings:<id>' for only that
// bonspiel's standings, 'draw:<id>' for an ad-hoc draw's results, or '' for the scoreboard.
function tvBonspiel() {
  return PropertiesService.getScriptProperties().getProperty('TV_BONSPIEL') || '';
}

function setTvView(body) {
  var props = PropertiesService.getScriptProperties();
  if (body.drawId) {
    props.setProperty('TV_BONSPIEL', 'draw:' + String(findDraw(body.drawId).id));
    return;
  }
  if (!body.bonspielId) {
    props.deleteProperty('TV_BONSPIEL');
    return;
  }
  var id = String(findBonspiel(body.bonspielId).id);
  props.setProperty('TV_BONSPIEL', body.standings ? 'standings:' + id : id);
}

// True when the TV shows this bonspiel, its whole page or only its standings.
function tvShowsBonspiel(id) {
  var tv = tvBonspiel();
  return tv === String(id) || tv === 'standings:' + id;
}

// The wheels on the TV, or null. They can be for any draw, not only the live one, so they carry their own team names.
function tvSpin() {
  var saved = PropertiesService.getScriptProperties().getProperty('TV_SPIN');
  var spin = saved ? JSON.parse(saved) : null;
  return spin && Date.now() - spin.at < SPIN_MAX_MS ? spin : null;
}

function saveSpin(spin) {
  spin.at = Date.now();
  PropertiesService.getScriptProperties().setProperty('TV_SPIN', JSON.stringify(spin));
}

// A game that has started keeps its hammer and stones.
function canSpin(row) {
  return Boolean(row.team1 && row.team2) && !JSON.parse(row.ends || '[]').length && String(row.final) !== 'true';
}

function drawGames(id) {
  return readTab('Games').filter(function (game) { return String(game.drawId) === String(id); })
    .sort(function (a, b) { return Number(a.sheet) - Number(b.sheet); });
}

function openSpin(body) {
  var draw = findDraw(body.id);
  var games = drawGames(draw.id).map(function (row) {
    return { sheet: Number(row.sheet), team1: String(row.team1), team2: String(row.team2), open: canSpin(row) };
  });
  if (!games.some(function (game) { return game.open; })) throw new Error('No sheet has two teams and no scores yet');
  saveSpin({ drawId: String(draw.id), name: String(draw.name), hammer: body.hammer === true, colour: body.colour === true, round: 0, games: games });
}

// The backend decides, so every screen shows the same result and it is recorded before the wheels stop.
// pick is the team the wheel lands on, and colour is the colour that team gets.
function spinWheels() {
  var spin = tvSpin();
  if (!spin) throw new Error('The wheels are no longer on the TV');
  if (!spin.hammer && !spin.colour) throw new Error('Choose hammer, colour or both');
  var rows = drawGames(spin.drawId);
  spin.games.forEach(function (game) {
    var row = rows.filter(function (item) { return Number(item.sheet) === game.sheet; })[0];
    game.open = Boolean(row) && canSpin(row);
    if (!game.open) return;
    game.pick = Math.random() < 0.5 ? 0 : 1;
    game.colour = '';
    if (spin.colour) {
      game.colour = Math.random() < 0.5 ? 'red' : 'blue';
      game.stone = game.pick === 0 ? game.colour : game.colour === 'red' ? 'blue' : 'red';
      row.stone1 = game.stone;
    }
    if (spin.hammer) row.hammer = game.pick;
    writeRow('Games', row._row, row);
  });
  spin.round += 1;
  saveSpin(spin);
}

function closeSpin() {
  PropertiesService.getScriptProperties().deleteProperty('TV_SPIN');
}

function saveLogo(body) {
  var data = String(body.data || '');
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) throw new Error('That is not a supported image');
  if (data.length > MAX_LOGO_CHARS) throw new Error('That image is too large');
  var item = { id: Utilities.getUuid().slice(0, 8), name: cleanText(body.name, 40) || 'Logo', data: data };
  appendRow('Logos', item);
  return { id: item.id };
}

function toLogo(row) {
  return { id: String(row.id), name: String(row.name), data: String(row.data), archived: String(row.archived) === 'true' };
}

function findLogo(id) {
  var row = readTab('Logos').filter(function (logo) { return String(logo.id) === String(id); })[0];
  if (!row) throw new Error('That logo no longer exists');
  return row;
}

function renameLogo(body) {
  var row = findLogo(body.id);
  var name = cleanText(body.name, 40);
  if (!name) throw new Error('Enter a club name');
  row.name = name;
  writeRow('Logos', row._row, row);
}

// An archived logo still shows wherever it is used, but leaves the logo choices.
function archiveLogo(body) {
  var row = findLogo(body.id);
  row.archived = body.archived ? 'true' : '';
  writeRow('Logos', row._row, row);
}

function deleteLogo(body) {
  deleteRows('Logos', readTab('Logos').filter(function (logo) { return String(logo.id) === String(body.id); }));
}

// ----- Score entry actions

function timerAction(body) {
  var row = findDraw(body.id);
  var now = Date.now();
  var startedAt = Number(row.startedAt);
  var left = Number(row.leftMs);
  var running = startedAt > 0;
  if (body.op === 'start') {
    if (!running) startedAt = now;
  } else if (body.op === 'pause') {
    if (running) { left -= now - startedAt; startedAt = 0; }
  } else if (body.op === 'adjust') {
    left += Number(body.ms) || 0;
  } else if (body.op === 'reset') {
    left = Number(row.minutes) * 60000;
    startedAt = 0;
  } else {
    throw new Error('Unknown timer action');
  }
  row.startedAt = startedAt;
  row.leftMs = left;
  writeRow('Draws', row._row, row);
  syncDrawClock(row, body.op);
}

// ----- Rink draw clock (the separate ACC Draw Clock app on the rink TV)
// Any draw with Show timer ticked (bonspiel or ad-hoc) also runs the rink clock: Start draw puts it
// on the clock, and pause, adjust and reset follow while the clock still shows it (league draws started on
// the Draw Clock are left alone). Off unless Script Properties hold DRAW_CLOCK_URL (the Draw Clock's /exec
// address) and DRAW_CLOCK_KEY (its SYNC_KEY). A failed call never stops the scoreboard timer.
// Run once from the Apps Script editor: approves calling the Draw Clock and checks the address and key.
function testDrawClock() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('DRAW_CLOCK_URL');
  if (!url || !props.getProperty('DRAW_CLOCK_KEY')) throw new Error('Set DRAW_CLOCK_URL and DRAW_CLOCK_KEY in Script Properties first');
  var state = JSON.parse(UrlFetchApp.fetch(url + '?mode=state').getContentText());
  // A sync for a draw that isn't on the clock changes nothing, so it only checks the key.
  var res = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'text/plain', muteHttpExceptions: true,
    payload: JSON.stringify({ cmd: 'sync', key: props.getProperty('DRAW_CLOCK_KEY'), arg: { runId: 'bsp-test', status: 'idle' } })
  });
  var out = JSON.parse(res.getContentText());
  if (!out.ok) throw new Error('The Draw Clock answered, but refused the key: ' + out.error);
  console.log('Draw Clock connected. It shows: ' + (state.status === 'idle' ? 'no draw' : state.label + ' (' + state.status + ')'));
}

// op is the timer action just done: 'start' takes the clock, 'reset' clears it, anything else follows.
// Show timer decides: a draw with its timer hidden never goes on the rink clock. A reset is always sent, and the
// Draw Clock ignores it unless it still shows this draw.
function syncDrawClock(draw, op) {
  if (op !== 'reset' && String(draw.showTimer) === 'false') return;
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('DRAW_CLOCK_URL');
  var key = props.getProperty('DRAW_CLOCK_KEY');
  if (!url || !key) return;
  var startedAt = Number(draw.startedAt);
  var left = Number(draw.leftMs);
  var status = op === 'reset' ? 'idle' : startedAt > 0 ? 'running' : 'paused';
  var arg = {
    runId: 'bsp-' + draw.id, label: String(draw.name), status: status,
    startedAt: startedAt, endsAt: startedAt + left, remainingMs: left, takeOver: op === 'start' && status === 'running'
  };
  try {
    var res = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'text/plain', muteHttpExceptions: true,
      payload: JSON.stringify({ cmd: 'sync', key: key, arg: arg })
    });
    var out = JSON.parse(res.getContentText());
    if (!out.ok) console.warn('Draw clock refused the sync: ' + out.error);
  } catch (err) {
    console.warn('Draw clock sync failed: ' + err);
  }
}

// An end is {team: 0|1, pts: 1-8} or, for a blank end, {team: null, pts: 0}.
// end: null removes the last end. An index equal to the end count adds the next end.
function setEnd(body) {
  var row = findGame(body.drawId, body.sheet);
  if (isElimination(row) && !hasBothTeams(row)) throw new Error('This game is still waiting for a team');
  if (isElimination(row) && String(row.final) === 'true') throw new Error('Reopen the game before changing its score');
  var ends = JSON.parse(row.ends || '[]');
  var index = Number(body.index);
  if (!(index >= 0) || index > ends.length || index >= 20) throw new Error('That end is out of order. Refresh and try again.');
  var moved = movedOf(row);
  if (moved && index < moved.at) throw new Error('Ends played before the teams moved can\'t be changed. Undo the move first.');
  if (body.end === null) {
    if (index !== ends.length - 1) throw new Error('Only the last end can be cleared');
    ends.pop();
  } else {
    var team = body.end.team === null ? null : Number(body.end.team);
    var pts = Number(body.end.pts);
    var valid = team === null ? pts === 0 : (team === 0 || team === 1) && pts >= 1 && pts <= 8 && pts % 1 === 0;
    if (!valid) throw new Error('That is not a valid score');
    ends[index] = { team: team, pts: pts };
  }
  row.ends = JSON.stringify(ends);
  writeRow('Games', row._row, row);
}

// body.hammer gives the hammer to team 0 or 1. Without it, the hammer goes to the other team.
function swapHammer(body) {
  var row = findGame(body.drawId, body.sheet);
  row.hammer = body.hammer === 0 || body.hammer === 1 ? body.hammer : Number(row.hammer) === 1 ? 0 : 1;
  writeRow('Games', row._row, row);
}

function setFinal(body) {
  var row = findGame(body.drawId, body.sheet);
  var final = body.final === true;
  var wasFinal = String(row.final) === 'true';
  if (final && (isElimination(row) || pairingOf(row)) && !hasBothTeams(row)) throw new Error('This game is still waiting for a team');
  if (final && isElimination(row) && winnerSlot(row) === 0) throw new Error('This game can\'t finish tied. Play an extra end.');
  if (!final && wasFinal) clearLaterSlots(row);
  row.final = final;
  writeRow('Games', row._row, row);
  if (final && isElimination(row)) fillLaterSlots(row);
}

// Finish draw on the scoring page: every game with at least one end scored becomes final, then the timer is
// reset, which also takes the draw off the rink clock. A game with no ends stays open unless body.unplayed is true
// (the scorer agreed it counts as a 0-0 tie). Open games, and any that can't finish (a tied playoff game), are listed in skipped.
function finishDraw(body) {
  var draw = findDraw(body.id);
  var skipped = [];
  readTab('Games').filter(function (game) {
    return String(game.drawId) === String(draw.id) && String(game.final) !== 'true' && (game.team1 || game.team2);
  }).sort(function (a, b) { return Number(a.sheet) - Number(b.sheet); }).forEach(function (game) {
    var sheet = Number(game.sheet);
    if (!body.unplayed && !JSON.parse(game.ends || '[]').length) { skipped.push({ sheet: sheet, reason: 'no ends scored' }); return; }
    try {
      setFinal({ drawId: draw.id, sheet: sheet, final: true });
    } catch (err) {
      skipped.push({ sheet: sheet, reason: err.message });
    }
  });
  timerAction({ id: draw.id, op: 'reset' });
  return { skipped: skipped };
}

// ----- Moving teams up a sheet partway through a draw

// row.moved, set when teams moved: {at: ends played before the move, slot: 0|1 (the team that changed), carry:
// 'team' (each team keeps its own score) or 'sheet' (the arriving team takes over the score), from: the team that
// was in the slot, lines: with carry 'team', each team's points per end before the move}.
function movedOf(row) {
  return row.moved ? JSON.parse(row.moved) : null;
}

// body.who: 'red' or 'blue' moves the teams with those stones; 'top' or 'bottom' the first or second team listed.
// Each of those teams goes up one sheet (the last sheet's goes to the first), keeping its stone colour.
function moveTeams(body) {
  var draw = findDraw(body.drawId);
  var carry = body.carry === 'sheet' ? 'sheet' : body.carry === 'team' ? 'team' : '';
  if (!carry) throw new Error('Choose whether the score moves with the teams');
  if (['red', 'blue', 'top', 'bottom'].indexOf(body.who) < 0) throw new Error('Choose which teams move');
  var games = readTab('Games').filter(function (game) {
    return String(game.drawId) === String(draw.id) && game.team1 && game.team2;
  }).sort(function (a, b) { return Number(a.sheet) - Number(b.sheet); });
  if (games.length < 2) throw new Error('Teams can only move with games on two or more sheets');
  var played = JSON.parse(games[0].ends || '[]').length;
  games.forEach(function (game) {
    var label = 'Sheet ' + game.sheet;
    if (movedOf(game)) throw new Error('The teams have already moved');
    if (String(game.final) === 'true') throw new Error(label + ' is already final');
    if (isElimination(game)) throw new Error('Teams can\'t move during playoff games');
    if (JSON.parse(game.ends || '[]').length !== played) throw new Error('Every sheet must have played the same number of ends first');
  });
  if (!played) throw new Error('Score at least one end before moving the teams');
  var slots = games.map(function (game) {
    if (body.who === 'top') return 0;
    if (body.who === 'bottom') return 1;
    if (String(game.stone1) !== 'red' && String(game.stone1) !== 'blue') throw new Error('Sheet ' + game.sheet + ' has no stone colours. Move the top or bottom teams instead.');
    return String(game.stone1) === body.who ? 0 : 1;
  });
  var lineOf = function (game, slot) {
    return JSON.parse(game.ends || '[]').map(function (end) { return end.team === slot ? end.pts : 0; });
  };
  var before = games.map(function (game, i) {
    var slot = slots[i] + 1;
    return { team: String(game['team' + slot]), logo: String(game['logo' + slot]), id: String(game['team' + slot + 'Id']), line: lineOf(game, slots[i]) };
  });
  games.forEach(function (game, i) {
    var from = (i + games.length - 1) % games.length;
    var slot = slots[i];
    var moved = { at: played, slot: slot, carry: carry, from: { team: before[i].team, logo: before[i].logo, id: before[i].id } };
    if (carry === 'team') {
      moved.lines = [];
      moved.lines[slot] = before[from].line;
      moved.lines[1 - slot] = lineOf(game, 1 - slot);
    }
    game['team' + (slot + 1)] = before[from].team;
    game['logo' + (slot + 1)] = before[from].logo;
    game['team' + (slot + 1) + 'Id'] = before[from].id;
    game.moved = JSON.stringify(moved);
    writeRow('Games', game._row, game);
  });
  return { moved: games.length };
}

// Puts each team back on its first sheet, as long as no end has been scored since the move.
function undoMove(body) {
  var draw = findDraw(body.drawId);
  var games = readTab('Games').filter(function (game) { return String(game.drawId) === String(draw.id) && movedOf(game); });
  if (!games.length) throw new Error('The teams haven\'t moved');
  games.forEach(function (game) {
    var moved = movedOf(game);
    if (String(game.final) === 'true' || JSON.parse(game.ends || '[]').length > moved.at) {
      throw new Error('Sheet ' + game.sheet + ' has scored an end since the move. Clear it first.');
    }
  });
  games.forEach(function (game) {
    putBack(game);
    writeRow('Games', game._row, game);
  });
}

function putBack(game) {
  var moved = movedOf(game);
  if (!moved) return;
  var slot = moved.slot + 1;
  game['team' + slot] = moved.from.team;
  game['logo' + slot] = moved.from.logo;
  game['team' + slot + 'Id'] = moved.from.id;
  game.moved = '';
}

// ----- Filling later games. A source is W:<gameId>, L:<gameId>, S:<seed> or P:<round>:<slot>.

function isElimination(row) {
  return row.phase === 'playoff' || row.phase === 'knockout';
}

// The [text, round, slot] of a seeded-round source, or null for any other game.
function pairingOf(row, slot) {
  return /^P:(\d+):(\d+)$/.exec(String(row['source' + (slot || 1)]));
}

function hasBothTeams(row) {
  return Boolean(row.team1Id && row.team2Id);
}

function hasStarted(row) {
  return String(row.final) === 'true' || JSON.parse(row.ends || '[]').length > 0;
}

// 1 or 2 for the team ahead, or 0 for a tie.
function winnerSlot(row) {
  var score = [0, 0];
  JSON.parse(row.ends || '[]').forEach(function (end) {
    if (end.team !== null) score[end.team] += end.pts;
  });
  return score[0] === score[1] ? 0 : score[0] > score[1] ? 1 : 2;
}

// Each later game with a slot waiting on this game, as {game, slot, source}.
function laterSlots(row) {
  var found = [];
  if (!row.gameId) return found;
  readTab('Games').forEach(function (game) {
    [1, 2].forEach(function (slot) {
      var source = String(game['source' + slot]);
      if (source === 'W:' + row.gameId || source === 'L:' + row.gameId) found.push({ game: game, slot: slot, source: source });
    });
  });
  return found;
}

function putTeam(game, slot, team) {
  game['team' + slot] = team ? team.name : '';
  game['logo' + slot] = team ? team.logo : '';
  game['team' + slot + 'Id'] = team ? team.id : '';
}

function fillLaterSlots(row) {
  var winner = winnerSlot(row);
  var teams = readTab('Teams');
  laterSlots(row).forEach(function (later) {
    var slot = later.source.charAt(0) === 'W' ? winner : 3 - winner;
    var id = String(row['team' + slot + 'Id']);
    putTeam(later.game, later.slot, teams.filter(function (team) { return String(team.id) === id; })[0]);
    writeRow('Games', later.game._row, later.game);
  });
}

function clearLaterSlots(row) {
  var slots = laterSlots(row);
  var started = slots.filter(function (later) { return hasStarted(later.game); })[0];
  if (started) throw new Error('A later game has already started. Clear that game before reopening this one.');
  slots.forEach(function (later) {
    putTeam(later.game, later.slot, null);
    writeRow('Games', later.game._row, later.game);
  });
}

// ----- Reading a bonspiel. Its cache entries are named by a version, so one write expires them all.

function toBonspiel(row) {
  return {
    id: String(row.id), name: String(row.name), startDate: String(row.startDate), format: String(row.format),
    status: String(row.status), settings: JSON.parse(row.settings || '{}'), archived: String(row.archived) === 'true',
    ccmEvent: row.ccmEvent ? JSON.parse(row.ccmEvent) : null
  };
}

function toTeam(row) {
  return {
    id: String(row.id), name: String(row.name), skip: String(row.skip), third: String(row.third), second: String(row.second),
    lead: String(row.lead), club: String(row.club), logo: String(row.logo), seed: Number(row.seed) || 0, pool: String(row.pool),
    standing: JSON.parse(row.standing || '{}')
  };
}

function teamsOf(id) {
  return readTab('Teams').filter(function (team) { return String(team.bonspielId) === String(id); });
}

function drawsOf(id) {
  return readTab('Draws').filter(function (draw) { return String(draw.bonspielId) === String(id); });
}

function gamesOf(draws) {
  var ids = draws.map(function (draw) { return String(draw.id); });
  return readTab('Games').filter(function (game) { return ids.indexOf(String(game.drawId)) >= 0; });
}

function findBonspiel(id) {
  var row = readTab('Bonspiels').filter(function (item) { return String(item.id) === String(id); })[0];
  if (!row) throw new Error('That bonspiel no longer exists');
  return row;
}

function buildBonspiel(id) {
  var draws = drawsOf(id);
  var games = gamesOf(draws);
  return {
    bonspiel: toBonspiel(findBonspiel(id)),
    teams: teamsOf(id).map(toTeam),
    draws: draws.map(function (row) { return toDraw(row, games); }),
    linkedDraws: allDraws().filter(function (draw) { return draw.teamsFrom === String(id); })
  };
}

function cachedBonspiel(id) {
  var cache = CacheService.getScriptCache();
  var key = 'bonspiel-' + (cache.get(CACHE_VERSION) || '0') + '-' + id;
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var result = buildBonspiel(id);
  try {
    cache.put(key, JSON.stringify(result), BONSPIEL_CACHE_SECONDS);
  } catch (err) {
    // A cache entry holds 100 KB. A larger event is read from the Sheet each time.
  }
  return result;
}

function expireBonspiels() {
  CacheService.getScriptCache().put(CACHE_VERSION, Date.now() + '-' + Math.random(), 21600);
}

// ----- Bonspiel admin actions

function wholeNumber(value, fallback, low, high) {
  var number = Math.floor(Number(value));
  return Math.min(Math.max(isNaN(number) ? fallback : number, low), high);
}

// A number rounded to hundredths, for points that can be fractions (0.5 a point scored).
function decimalNumber(value, fallback, low, high) {
  var number = Number(value);
  if (value === '' || value === null || value === undefined || isNaN(number)) number = fallback;
  return Math.min(Math.max(Math.round(number * 100) / 100, low), high);
}

function cleanSettings(settings) {
  var s = settings || {};
  return {
    gamesPerTeam: wholeNumber(s.gamesPerTeam, 3, 1, MAX_TEAMS - 1),
    poolCount: wholeNumber(s.poolCount, 2, 1, 4),
    playoffSize: wholeNumber(s.playoffSize, 4, 0, MAX_TEAMS),
    pointsWin: wholeNumber(s.pointsWin, 2, 0, 10),
    pointsTie: wholeNumber(s.pointsTie, 1, 0, 10),
    pointsLoss: wholeNumber(s.pointsLoss, 0, 0, 10),
    trackEnds: s.trackEnds === true,
    pointsPerEnd: wholeNumber(s.pointsPerEnd, 1, 0, 10),
    scorePoints: s.scorePoints === true,
    pointsPerScore: decimalNumber(s.pointsPerScore, 1, 0, 10),
    maxEndPoints: wholeNumber(s.maxEndPoints, 0, 0, 8),
    drawToButton: s.drawToButton === true,
    ends: wholeNumber(s.ends, 8, 1, 12),
    minutes: wholeNumber(s.minutes, 95, 1, 600),
    standingsView: s.standingsView === 'overall' ? 'overall' : 'pools'
  };
}

var SCORING_FIELDS = ['pointsWin', 'pointsTie', 'pointsLoss', 'trackEnds', 'pointsPerEnd', 'scorePoints', 'pointsPerScore', 'maxEndPoints'];
function cleanScoring(scoring) {
  var s = cleanSettings(scoring);
  var out = {};
  SCORING_FIELDS.forEach(function (field) { out[field] = s[field]; });
  return out;
}

function saveBonspiel(body) {
  var input = body.bonspiel || {};
  if (FORMATS.indexOf(input.format) < 0) throw new Error('Choose a format');
  var row = input.id ? findBonspiel(input.id) : null;
  var item = row || { id: Utilities.getUuid().slice(0, 8), status: 'setup' };
  item.name = cleanText(input.name, 60) || 'Bonspiel';
  item.startDate = cleanText(input.startDate, 10);
  item.format = input.format;
  item.settings = JSON.stringify(cleanSettings(input.settings));
  // Left out, the CCM event stays as it is. Null or blank unlinks it.
  if (input.ccmEvent !== undefined) item.ccmEvent = cleanCcmEvent(input.ccmEvent);
  if (row) writeRow('Bonspiels', row._row, item); else appendRow('Bonspiels', item);
  return { id: item.id };
}

function removeDraws(draws) {
  var ids = draws.map(function (draw) { return String(draw.id); });
  deleteRows('Games', gamesOf(draws));
  deleteRows('Draws', draws);
  if (ids.indexOf(liveId()) >= 0) PropertiesService.getScriptProperties().deleteProperty('LIVE_DRAW');
}

function deleteBonspiel(body) {
  var row = findBonspiel(body.id);
  if (tvShowsBonspiel(body.id)) setTvView({});
  removeDraws(drawsOf(body.id));
  deleteRows('Teams', teamsOf(body.id));
  deleteRows('Players', playersOf(body.id));
  deleteRows('Bonspiels', [findBonspiel(row.id)]);
}

// An archived bonspiel keeps everything, but leaves the public list, the TV and the admin pickers.
function archiveBonspiel(body) {
  var row = findBonspiel(body.id);
  row.archived = body.archived ? 'true' : '';
  writeRow('Bonspiels', row._row, row);
  if (body.archived && tvShowsBonspiel(row.id)) setTvView({});
}

// ----- Players, from a CCM event's registrations or added by hand

function cleanCcmEvent(event) {
  if (!event || !cleanText(event.id, 20)) return '';
  return JSON.stringify({ id: cleanText(event.id, 20), name: cleanText(event.name, 100), date: cleanText(event.date, 10) });
}

function cleanPositions(list) {
  return POSITIONS.filter(function (position) { return (list || []).indexOf(position) >= 0; });
}

function playersOf(id) {
  return readTab('Players').filter(function (player) { return String(player.bonspielId) === String(id); });
}

function toPlayer(row) {
  return {
    id: String(row.id), ccmId: String(row.ccmId), name: String(row.name), email: String(row.email), status: String(row.status),
    drawTime: String(row.drawTime), notes: String(row.notes), positions: cleanPositions(String(row.positions).split(',')),
    group: String(row.group || '')
  };
}

// The season a 'YYYY-MM-DD' date falls in, by its first year. A season runs from June 1, as in the Payment Tracker.
function seasonOf(date) {
  var year = Number(String(date).slice(0, 4));
  return Number(String(date).slice(5, 7)) >= 6 ? year : year - 1;
}

function ccmEvents() {
  return ccmEventsIn(ccmRegistrants(), Utilities.formatDate(new Date(), 'America/Toronto', 'yyyy-MM-dd'));
}

// This season's events in the registrant export, newest first, for linking a bonspiel. players leaves out
// cancellations. today is 'YYYY-MM-DD'.
function ccmEventsIn(registrants, today) {
  var season = seasonOf(today);
  var events = {};
  registrants.forEach(function (reg) {
    if (!reg.eventId || seasonOf(reg.eventDate) !== season) return;
    var event = events[reg.eventId] || (events[reg.eventId] = { id: reg.eventId, name: reg.event, date: reg.eventDate, players: 0 });
    if (!/cancel/i.test(reg.status)) event.players += 1;
  });
  return {
    events: Object.keys(events).map(function (id) { return events[id]; })
      .sort(function (a, b) { return b.date.localeCompare(a.date) || Number(b.id) - Number(a.id); })
  };
}

function listPlayers(body) {
  findBonspiel(body.id);
  return { players: playersOf(body.id).map(toPlayer) };
}

function fetchPlayers(body) {
  var bonspiel = toBonspiel(findBonspiel(body.id));
  if (!bonspiel.ccmEvent) throw new Error('This bonspiel is not linked to a CCM event');
  return ccmRegistrants().filter(function (reg) { return reg.eventId === bonspiel.ccmEvent.id; });
}

function playerFields(reg) {
  return { name: cleanText(reg.name, 80), email: cleanText(reg.email, 120), status: cleanText(reg.status, 40),
    drawTime: cleanText(reg.drawTime, 40), notes: cleanText(reg.notes, 500), group: cleanText(reg.group, 80) };
}

// Brings the players in line with the event's registrations: new ones are added, changed ones updated, and
// cancelled or removed ones taken off. Positions already ticked are kept, and a player with none ticked gets the
// ones from the registration form. Players added by hand are left alone.
function importPlayers(body, registrants) {
  findBonspiel(body.id);
  var byCcm = {};
  registrants.forEach(function (reg) { if (!/cancel/i.test(reg.status)) byCcm[reg.id] = reg; });
  var existing = playersOf(body.id).filter(function (row) { return String(row.ccmId); });
  var seen = {};
  var updated = 0;
  existing.forEach(function (row) {
    var reg = byCcm[String(row.ccmId)];
    if (!reg) return;
    seen[reg.id] = true;
    var next = playerFields(reg);
    // A player with nothing ticked yet takes the positions from the registration form.
    var form = cleanPositions(reg.positions);
    if (!String(row.positions) && form.length) next.positions = form.join(',');
    if (!Object.keys(next).some(function (key) { return String(row[key]) !== next[key]; })) return;
    Object.keys(next).forEach(function (key) { row[key] = next[key]; });
    writeRow('Players', row._row, row);
    updated += 1;
  });
  var gone = existing.filter(function (row) { return !byCcm[String(row.ccmId)]; });
  deleteRows('Players', gone);
  var added = Object.keys(byCcm).filter(function (id) { return !seen[id]; }).map(function (id) {
    var reg = byCcm[id];
    var item = playerFields(reg);
    item.id = Utilities.getUuid().slice(0, 8);
    item.bonspielId = String(body.id);
    item.ccmId = reg.id;
    item.positions = cleanPositions(reg.positions).join(',');
    return item;
  });
  appendRows('Players', added);
  return { added: added.length, updated: updated, removed: gone.length, players: playersOf(body.id).map(toPlayer) };
}

// A player from CCM can only have positions changed, because the next import replaces the rest.
function savePlayer(body) {
  var input = body.player || {};
  findBonspiel(input.bonspielId);
  var row = input.id ? playersOf(input.bonspielId).filter(function (player) { return String(player.id) === String(input.id); })[0] : null;
  if (input.id && !row) throw new Error('That player no longer exists');
  var item = row || { id: Utilities.getUuid().slice(0, 8), bonspielId: String(input.bonspielId), ccmId: '', status: '', drawTime: '' };
  if (!String(item.ccmId)) {
    item.name = cleanText(input.name, 80);
    if (!item.name) throw new Error('Enter the player\'s name');
    item.email = cleanText(input.email, 120);
    item.notes = cleanText(input.notes, 500);
  }
  item.positions = cleanPositions(input.positions).join(',');
  if (row) writeRow('Players', row._row, item); else appendRow('Players', item);
  return { id: item.id };
}

function deletePlayer(body) {
  var row = readTab('Players').filter(function (player) { return String(player.id) === String(body.id); })[0];
  if (!row) return;
  if (String(row.ccmId)) throw new Error('This player registered through CCM. Cancel the registration there instead.');
  deleteRows('Players', [row]);
}

function saveTeam(body) {
  var input = body.team || {};
  findBonspiel(input.bonspielId);
  var teams = teamsOf(input.bonspielId);
  var row = teams.filter(function (team) { return String(team.id) === String(input.id); })[0];
  if (input.id && !row) throw new Error('That team no longer exists');
  if (!row && teams.length >= MAX_TEAMS) throw new Error('A bonspiel can have up to ' + MAX_TEAMS + ' teams');
  var item = row || { id: Utilities.getUuid().slice(0, 8), bonspielId: input.bonspielId };
  var oldName = row ? String(row.name) : '';
  teamFields(item, input);
  if (row) writeRow('Teams', row._row, item); else appendRow('Teams', item);
  // A renamed team shows its new name on games already scheduled.
  gamesOf(drawsOf(input.bonspielId)).forEach(function (game) {
    var slot = String(game.team1Id) === String(item.id) ? 1 : String(game.team2Id) === String(item.id) ? 2 : 0;
    if (!slot) return;
    putTeam(game, slot, item);
    writeRow('Games', game._row, game);
  });
  // Hand-made draws linked to the bonspiel hold team names, so a game with the team's old or new name follows it too.
  var key = function (name) { return String(name).trim().toLowerCase(); };
  var names = [key(oldName), key(item.name)].filter(Boolean);
  var linked = readTab('Draws').filter(function (draw) { return String(draw.teamsFrom) === String(input.bonspielId); });
  gamesOf(linked).forEach(function (game) {
    var changed = false;
    [1, 2].forEach(function (slot) {
      if (names.indexOf(key(game['team' + slot])) < 0) return;
      game['team' + slot] = item.name;
      game['logo' + slot] = item.logo;
      changed = true;
    });
    if (changed) writeRow('Games', game._row, game);
  });
  return { id: item.id };
}

function teamFields(item, input) {
  item.skip = cleanText(input.skip, 40);
  item.name = cleanText(input.name, 40) || item.skip || 'Team';
  item.third = cleanText(input.third, 40);
  item.second = cleanText(input.second, 40);
  item.lead = cleanText(input.lead, 40);
  item.club = cleanText(input.club, 60);
  item.logo = cleanText(input.logo, 40);
  item.seed = input.seed ? wholeNumber(input.seed, 0, 0, MAX_TEAMS) : '';
  item.pool = cleanText(input.pool, 2);
  return item;
}

// Several new teams in one write, for teams made from the players.
function addTeams(body) {
  findBonspiel(body.bonspielId);
  var input = body.teams || [];
  if (!input.length) throw new Error('There are no teams to add');
  if (teamsOf(body.bonspielId).length + input.length > MAX_TEAMS) throw new Error('A bonspiel can have up to ' + MAX_TEAMS + ' teams');
  var items = input.map(function (team) {
    return teamFields({ id: Utilities.getUuid().slice(0, 8), bonspielId: String(body.bonspielId) }, team);
  });
  appendRows('Teams', items);
  return { ids: items.map(function (item) { return item.id; }) };
}

function deleteTeam(body) {
  var row = readTab('Teams').filter(function (team) { return String(team.id) === String(body.id); })[0];
  if (!row) throw new Error('That team no longer exists');
  var used = gamesOf(drawsOf(row.bonspielId)).some(function (game) {
    return String(game.team1Id) === String(body.id) || String(game.team2Id) === String(body.id);
  });
  if (used) throw new Error('That team is on the schedule. Generate a new schedule first.');
  deleteRows('Teams', [row]);
}

function saveSeeding(body) {
  var teams = teamsOf(body.id);
  (body.teams || []).forEach(function (input) {
    var row = teams.filter(function (team) { return String(team.id) === String(input.id); })[0];
    if (!row) throw new Error('That team no longer exists');
    row.seed = input.seed ? wholeNumber(input.seed, 0, 0, MAX_TEAMS) : '';
    row.pool = cleanText(input.pool, 2);
    writeRow('Teams', row._row, row);
  });
}

// body.teams: [{id, standing: {points: 7, ...}}]. A blank number goes back to the one worked out from the games.
function saveStandings(body) {
  findBonspiel(body.id);
  var teams = teamsOf(body.id);
  (body.teams || []).forEach(function (input) {
    var row = teams.filter(function (team) { return String(team.id) === String(input.id); })[0];
    if (!row) throw new Error('That team no longer exists');
    var standing = {};
    STANDING_FIELDS.forEach(function (field) {
      var value = (input.standing || {})[field];
      if (value === '' || value === null || value === undefined || isNaN(Number(value))) return;
      standing[field] = wholeNumber(value, 0, -999, 999);
    });
    row.standing = Object.keys(standing).length ? JSON.stringify(standing) : '';
    writeRow('Teams', row._row, row);
  });
}

// Puts the bonspiel back as if nothing had been played: its draws and the hand-made draws linked to it lose their
// scores and timers, games filled from results or seeds wait for their teams again, and typed standings go.
function resetResults(body) {
  var row = findBonspiel(body.id);
  var id = String(body.id);
  var draws = readTab('Draws').filter(function (draw) { return String(draw.bonspielId) === id || String(draw.teamsFrom) === id; });
  draws.forEach(function (draw) {
    var used = Number(draw.startedAt) > 0 || Number(draw.leftMs) !== Number(draw.minutes) * 60000;
    draw.startedAt = 0;
    draw.leftMs = Number(draw.minutes) * 60000;
    writeRow('Draws', draw._row, draw);
    if (used) syncDrawClock(draw, 'reset'); // Takes the draw off the rink clock if it's still showing there.
  });
  gamesOf(draws).forEach(function (game) {
    putBack(game);
    game.ends = '[]';
    game.final = false;
    [1, 2].forEach(function (slot) {
      if (String(game['source' + slot])) putTeam(game, slot, null);
    });
    writeRow('Games', game._row, game);
  });
  teamsOf(id).forEach(function (team) {
    team.standing = '';
    writeRow('Teams', team._row, team);
  });
  row.status = drawsOf(id).length ? 'scheduled' : 'setup';
  writeRow('Bonspiels', row._row, row);
}

// Reset results on an ad-hoc draw's results page: clears every end and final, and resets the timer (which also
// takes the draw off the rink clock). Teams, stones and hammer stay. A bonspiel's draws use Reset all results instead.
function resetDrawResults(body) {
  var draw = findDraw(body.id);
  if (String(draw.bonspielId) || String(draw.teamsFrom)) throw new Error('This draw is in a bonspiel. Use Reset all results on the bonspiel page.');
  readTab('Games').filter(function (game) { return String(game.drawId) === String(draw.id); }).forEach(function (game) {
    putBack(game);
    game.ends = '[]';
    game.final = false;
    writeRow('Games', game._row, game);
  });
  timerAction({ id: draw.id, op: 'reset' });
}

// body.draws: [{name, startsAt, games: [{sheet, id, team1Id, team2Id, source1, source2, phase, bracket, hammer}]}]
function saveSchedule(body) {
  var row = findBonspiel(body.id);
  var settings = cleanSettings(JSON.parse(row.settings || '{}'));
  var teams = {};
  teamsOf(body.id).forEach(function (team) { teams[String(team.id)] = team; });
  var inputs = body.draws || [];
  if (!inputs.length) throw new Error('The schedule has no draws');
  var old = drawsOf(body.id);
  if (gamesOf(old).some(hasStarted)) throw new Error('Scores have been entered, so this schedule can\'t be replaced');

  // Game ids are only unique within a schedule, so the bonspiel id makes them unique in the tab.
  var qualify = function (id) { return id ? body.id + '.' + cleanText(id, 20) : ''; };
  var qualifySource = function (source) {
    var text = cleanText(source, 24);
    if (!text) return '';
    if (!/^(W|L|S|P):.+$/.test(text)) throw new Error('A game has a bad source');
    return /^[SP]/.test(text) ? text : text.slice(0, 2) + qualify(text.slice(2));
  };

  var drawRows = [];
  var gameRows = [];
  inputs.forEach(function (input, index) {
    var drawId = Utilities.getUuid().slice(0, 8);
    var startsAt = cleanText(input.startsAt, 16);
    var draw = {
      id: drawId, name: cleanText(input.name, 60) || 'Draw ' + (index + 1), date: startsAt.slice(0, 10), ends: settings.ends,
      minutes: settings.minutes, startedAt: 0, leftMs: settings.minutes * 60000, showTimer: true,
      bonspielId: body.id, startsAt: startsAt
    };
    drawRows.push(draw);
    var seen = {};
    for (var sheet = 1; sheet <= SHEETS; sheet++) {
      var game = (input.games || []).filter(function (g) { return Number(g.sheet) === sheet; })[0];
      // Like a hand-made draw, stones and hammer start unchosen, for the wheels or the scorer to decide.
      var next = { drawId: drawId, sheet: sheet, stone1: '', hammer: '', ends: '[]', final: false };
      if (game) {
        [1, 2].forEach(function (slot) {
          var id = String(game['team' + slot + 'Id'] || '');
          if (id && !teams[id]) throw new Error('A game has a team that isn\'t in this bonspiel');
          if (id && seen[id]) throw new Error('A team is on two sheets in ' + draw.name);
          if (id) seen[id] = true;
          putTeam(next, slot, teams[id]);
          next['source' + slot] = qualifySource(game['source' + slot]);
        });
        next.gameId = qualify(game.id);
        if (game.hammer === 0 || game.hammer === 1) next.hammer = game.hammer;
        next.phase = cleanText(game.phase, 10);
        next.bracket = cleanText(game.bracket, 10);
      }
      gameRows.push(next);
    }
  });
  removeDraws(old);
  appendRows('Draws', drawRows);
  appendRows('Games', gameRows);
  row = findBonspiel(body.id);
  row.status = 'scheduled';
  writeRow('Bonspiels', row._row, row);
}

function deleteSchedule(body) {
  findBonspiel(body.id);
  var draws = drawsOf(body.id);
  if (!draws.length) throw new Error('There is no schedule to delete');
  if (gamesOf(draws).some(hasStarted)) throw new Error('Scores have been entered, so this schedule can\'t be deleted');
  removeDraws(draws);
  var row = findBonspiel(body.id);
  row.status = 'setup';
  writeRow('Bonspiels', row._row, row);
}

// body.seeds: team ids, best seed first. Fills every game slot with a source of S:<seed>.
function seedPlayoffs(body) {
  var row = findBonspiel(body.id);
  var teams = teamsOf(body.id);
  var games = gamesOf(drawsOf(body.id));
  var seeds = body.seeds || [];
  var seeded = games.filter(function (game) { return /^S:/.test(game.source1) || /^S:/.test(game.source2); });
  if (!seeded.length) throw new Error('This bonspiel has no playoff to seed');
  if (games.some(function (game) { return game.phase === 'pool' && String(game.final) !== 'true'; })) throw new Error('Finish every pool game first');
  if (games.some(function (game) { return game.phase === 'playoff' && hasStarted(game); })) throw new Error('The playoffs have already started');
  var picked = seeds.map(function (id) {
    var team = teams.filter(function (item) { return String(item.id) === String(id); })[0];
    if (!team) throw new Error('A seed isn\'t in this bonspiel');
    return team;
  });
  if (picked.some(function (team, i) { return picked.indexOf(team) !== i; })) throw new Error('A team is seeded twice');
  seeded.forEach(function (game) {
    [1, 2].forEach(function (slot) {
      var match = /^S:(\d+)$/.exec(String(game['source' + slot]));
      if (!match) return;
      var team = picked[Number(match[1]) - 1];
      if (!team) throw new Error('Choose a team for seed ' + match[1]);
      putTeam(game, slot, team);
    });
    writeRow('Games', game._row, game);
  });
  row.status = 'playoffs';
  writeRow('Bonspiels', row._row, row);
}

// body.teams: team ids for slots 1, 2, 3 and so on. Fills every game slot with a source of P:<round>:<slot>.
function seedRound(body) {
  findBonspiel(body.id);
  var round = Number(body.round);
  var teams = teamsOf(body.id);
  var games = gamesOf(drawsOf(body.id));
  var roundOf = function (game) { return pairingOf(game) ? Number(pairingOf(game)[1]) : 1; };
  var slots = games.filter(function (game) { return pairingOf(game) && roundOf(game) === round; });
  if (!slots.length) throw new Error('This bonspiel has no round to seed');
  if (games.some(function (game) { return game.phase === 'pool' && roundOf(game) < round && String(game.final) !== 'true'; })) throw new Error('Finish the earlier rounds first');
  if (slots.some(hasStarted)) throw new Error('This round has already started');
  var picked = (body.teams || []).map(function (id) {
    var team = teams.filter(function (item) { return String(item.id) === String(id); })[0];
    if (!team) throw new Error('A team isn\'t in this bonspiel');
    return team;
  });
  if (picked.some(function (team, i) { return picked.indexOf(team) !== i; })) throw new Error('A team is in two games');
  slots.forEach(function (game) {
    [1, 2].forEach(function (slot) {
      var team = picked[Number(pairingOf(game, slot)[2]) - 1];
      if (!team) throw new Error('Choose a team for every game');
      putTeam(game, slot, team);
    });
    writeRow('Games', game._row, game);
  });
}
