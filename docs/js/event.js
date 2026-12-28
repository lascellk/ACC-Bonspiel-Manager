// Public event page: the live scoreboard, schedule, live and final scores, standings, brackets and teams. No PIN.
// With ?tv=1 it fills a TV and moves through its tabs by itself.
import { hasTeams } from './core.js';
import { configured, get, getPin, post, serverNow } from './api.js';
import { currentBonspiel, drawResults, FORMATS, fullSchedule } from './bonspiel.js';
import { bracketHtml, scheduleHtml, standingsHtml, teamsHtml } from './bonspiel-view.js';
import { endHeader, esc, lineColumns, loadLogos, notConfiguredNotice, paintClock, teamRow, toast } from './view.js';

const $ = (selector) => document.querySelector(selector);
const POLL_MS = 20000;
const LIVE_POLL_MS = 5000;
const TAB_MS = 12000;
const SCROLL_STEP_MS = 40;
const SCROLL_STEP_PX = 1.5;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let data = null;
let liveId = '';
let tab = 'Schedule';
let shown = '';
let live = null; // The draw live on the scoreboard, from any bonspiel.
let liveShown = '';
let picked = false; // True once the visitor chooses a tab; until then a live draw opens on the Live tab.
let onTv = false;
let only = ''; // A single tab to show, from ?only=.
let adHocId = '';

const usesBracket = () => data.draws.some((draw) => draw.games.some((game) => game.bracket));
const usesStandings = () => ['pools', 'fixed'].includes(data.bonspiel.format);

// The Live tab shows only while one of this page's draws is live. The TV already has the scoreboard behind this page.
function liveHere() {
  if (onTv || !live || !data) return false;
  if (data.adHoc) return live.id === adHocId;
  return [...data.draws, ...data.linkedDraws].some((draw) => draw.id === live.id);
}

function tabs() {
  // ?only=Standings (the TV's standings view) keeps to that one tab while the bonspiel has it.
  if (only && !data.adHoc && only === 'Standings' && usesStandings()) return [only];
  const first = liveHere() ? ['Live'] : [];
  if (data.adHoc) return [...first, 'Results', 'Scores'];
  return [...first, 'Schedule', ...(usesStandings() ? ['Standings'] : []), ...(usesBracket() ? ['Bracket'] : []), 'Teams'];
}

// The saved schedule and the hand-made draws linked to this bonspiel, in order of start.
function scheduleDraws() {
  return fullSchedule(data.draws, data.linkedDraws);
}

// The four sheets end by end, as on the scoring page, but read-only.
function liveHtml() {
  const columns = lineColumns(live);
  document.documentElement.style.setProperty('--ends', columns);
  const head = `<div class="panel-head"><p>${esc(live.name)}</p>${live.showTimer ? '<span id="live-clock" class="clock">--:--</span>' : ''}</div>`;
  return head + `<div class="sheets live-sheets">${live.games.map((game) => {
    const status = game.final ? 'Final' : `End ${game.ends.length + 1}`;
    return `<div class="sheet ${hasTeams(game) ? '' : 'sheet-empty'}">
      <span class="sheet-title"><b>Sheet ${game.sheet}</b><span>${hasTeams(game) ? status : 'No game'}</span></span>
      ${hasTeams(game) ? endHeader(columns, game) + teamRow(game, 0, columns) + teamRow(game, 1, columns) : ''}
    </div>`;
  }).join('')}</div>`;
}

function body() {
  if (tab === 'Live') return liveHtml();
  if (tab === 'Results') return standingsHtml(data);
  if (tab === 'Scores') return scheduleHtml(data.linkedDraws, liveId);
  if (tab === 'Standings') return standingsHtml(data);
  if (tab === 'Bracket') return bracketHtml(data.draws);
  if (tab === 'Teams') return teamsHtml(data.teams);
  return scheduleHtml(scheduleDraws(), liveId);
}

function render() {
  const available = tabs();
  if (!picked && available[0] === 'Live') tab = 'Live';
  if (!available.includes(tab)) [tab] = available;
  $('#tabs').hidden = false;
  $('#tabs').innerHTML = available.map((name) => `<button type="button" data-tab="${name}" class="${name === tab ? 'on' : ''}">${name}</button>`).join('');
  $('#content').innerHTML = `<section class="panel"><h2>${esc(tab)}</h2>${body()}</section>`;
  paintLiveClock();
}

function paintLiveClock() {
  const clock = document.getElementById('live-clock');
  if (clock && live) paintClock(clock, live, serverNow());
}

// The live draw changes every end, so it is read more often than the rest of the bonspiel.
function setLive(draw) {
  const next = JSON.stringify(draw || null);
  if (next === liveShown) return;
  const had = data ? tabs().includes('Live') : false;
  liveShown = next;
  live = draw || null;
  liveId = live?.id || '';
  if (data && (tab === 'Live' || had !== tabs().includes('Live'))) render();
}

async function pollLive() {
  if (document.visibilityState === 'hidden' || !data) return;
  try {
    const result = await get();
    $('#offline').hidden = true;
    setLive(result.draw);
  } catch {
    $('#offline').hidden = false;
  }
}

// Slowly shows anything too long for the screen. True if there was anything to scroll.
async function scrollToEnd(box) {
  let position = 0;
  while (position < box.scrollHeight - box.clientHeight) {
    position += SCROLL_STEP_PX;
    box.scrollTop = position;
    await wait(SCROLL_STEP_MS);
  }
  return position > 0;
}

async function rotateTabs() {
  const box = $('#content');
  for (;;) {
    await wait(TAB_MS);
    if (!data) continue;
    if (await scrollToEnd(box)) await wait(TAB_MS / 2);
    const available = tabs();
    tab = available[(available.indexOf(tab) + 1) % available.length];
    render();
    box.scrollTop = 0;
  }
}

function renderList(all) {
  const bonspiels = all.filter((item) => !item.archived);
  const newestFirst = [...bonspiels].sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
  $('#content').innerHTML = `<section class="panel"><h2>Bonspiels</h2>${bonspiels.length ? `<div class="draw-list">${newestFirst.map((item) => `<article class="draw-card">
    <h3><a href="event.html?id=${esc(item.id)}">${esc(item.name)}</a></h3>
    <p>${esc(item.startDate)} · ${esc(FORMATS[item.format] || '')}</p>
  </article>`).join('')}</div>` : '<p class="empty">No bonspiels yet.</p>'}</section>`;
}

async function refresh(id) {
  if (document.visibilityState === 'hidden') return;
  try {
    const result = await get('bonspiel', { id });
    $('#offline').hidden = true;
    const next = JSON.stringify([result.bonspiel, result.teams, result.draws, result.linkedDraws, result.draw?.id]);
    if (next === shown) return;
    shown = next;
    data = result;
    live = result.draw || null;
    liveShown = JSON.stringify(live);
    liveId = live?.id || '';
    $('#event-title').textContent = data.bonspiel.name;
    document.title = data.bonspiel.name;
    render();
  } catch {
    $('#offline').hidden = false;
  }
}

// An ad-hoc draw's results (?draw=<id>): a table ranked by the draw's own points, and its scores.
async function refreshDraw(id) {
  if (document.visibilityState === 'hidden') return;
  try {
    const result = await get('draws');
    $('#offline').hidden = true;
    const found = result.draws.find((item) => item.id === id);
    const next = JSON.stringify([found, result.liveId]);
    if (next === shown) return;
    shown = next;
    if (!found) {
      data = null;
      $('#tabs').hidden = true;
      $('#content').innerHTML = '<section class="panel"><p class="empty">This draw no longer exists.</p></section>';
      return;
    }
    data = { ...drawResults(found), adHoc: true };
    live = result.draw || null;
    liveShown = JSON.stringify(live);
    liveId = result.liveId;
    $('#event-title').textContent = `${found.name} results`;
    document.title = `${found.name} results`;
    render();
  } catch {
    $('#offline').hidden = false;
  }
}

// Only on a device that has signed in to the scoring or admin pages, and never on the TV. The backend
// still needs the admin PIN.
$('#reset-results').addEventListener('click', async () => {
  const id = new URLSearchParams(location.search).get('draw');
  if (!confirm('Reset the results of this draw? Every score and final is cleared and the timer is reset. This can\'t be undone.')) return;
  try {
    await post('resetDrawResults', { id });
    toast('Results reset');
    shown = '';
    await refreshDraw(id);
  } catch (error) {
    toast(error.message);
  }
});

$('#tabs').addEventListener('click', (event) => {
  if (!event.target.dataset.tab) return;
  tab = event.target.dataset.tab;
  picked = true;
  render();
});

async function start() {
  if (!configured) return notConfiguredNotice();
  await loadLogos().catch(() => {});
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  const drawId = params.get('draw');
  onTv = params.has('tv');
  only = params.get('only') || '';
  setInterval(paintLiveClock, 250);
  if (!onTv) setInterval(pollLive, LIVE_POLL_MS);
  if (drawId) {
    adHocId = drawId;
    document.body.classList.toggle('event-tv', params.has('tv'));
    $('#reset-results').hidden = params.has('tv') || !getPin();
    await refreshDraw(drawId);
    setInterval(() => refreshDraw(drawId), POLL_MS);
    if (params.has('tv')) rotateTabs();
    return;
  }
  if (!id) {
    // The table sign links here with no id: open the bonspiel that's on. ?list=1 shows them all.
    const [{ bonspiels }, live] = await Promise.all([get('bonspiels'), get()]);
    const current = params.has('list') ? null : currentBonspiel(bonspiels, live.draw, new Date().toLocaleDateString('en-CA'));
    if (!current) return renderList(bonspiels);
    return location.replace(`event.html?id=${current.id}`);
  }
  document.body.classList.toggle('event-tv', onTv);
  $('#all-link').hidden = onTv;
  await refresh(id);
  setInterval(() => refresh(id), POLL_MS);
  if (onTv) rotateTabs();
}

start().catch((error) => toast(error.message));
