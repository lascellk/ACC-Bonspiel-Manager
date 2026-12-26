// Score entry page: all four sheets, the draw timer, and end-by-end scoring.
import { drawTitle, hammerAt, hasTeams, MAX_POINTS, stoneOf, teamName, timerPhase, totals } from './core.js';
import { configured, post, serverNow, watch } from './api.js';
import { endHeader, esc, HAMMER_ICON, lineColumns, notConfiguredNotice, paintClock, requirePin, stoneIcon, teamRow, toast, loadLogos } from './view.js';

const $ = (selector) => document.querySelector(selector);
let draw; // Undefined until the first reply, then null when no draw is live.
let openSheet = null;
let editIndex = null;

function renderTimer() {
  if (!draw) return;
  paintClock($('#clock'), draw, serverNow());
  const phase = timerPhase(draw, serverNow());
  const button = $('#timer-button');
  const labels = { ready: 'Start draw', running: 'Pause', paused: 'Resume' };
  button.hidden = phase === 'expired';
  button.textContent = labels[phase] || '';
  button.classList.toggle('primary', phase !== 'running');
  $('#reset-button').hidden = phase === 'ready';
}

function renderSheets() {
  $('#draw-name').textContent = draw ? drawTitle(draw) : 'No draw is live';
  $('#timer-bar').hidden = !draw?.showTimer;
  if (!draw) {
    $('#sheets').innerHTML = `<p class="empty">Set up a draw on the <a href="admin.html">admin page</a>.</p>`;
    return;
  }
  const columns = lineColumns(draw);
  document.documentElement.style.setProperty('--ends', columns);
  $('#sheets').innerHTML = draw.games.map((game) => {
    const status = game.final ? 'Final' : `End ${game.ends.length + 1}`;
    return `<button class="sheet ${hasTeams(game) ? '' : 'sheet-empty'}" data-sheet="${game.sheet}" type="button" ${hasTeams(game) ? '' : 'disabled'}>
      <span class="sheet-title"><b>Sheet ${game.sheet}</b><span>${hasTeams(game) ? status : 'No game'}</span></span>
      ${hasTeams(game) ? endHeader(columns, game) + teamRow(game, 0, columns) + teamRow(game, 1, columns) : ''}
    </button>`;
  }).join('') + (draw.games.some(hasTeams) ? `<div class="score-actions">${moveButton()}<button id="finish-draw" class="finish-draw" type="button">Finish draw</button></div>` : '');
}

// ----- Moving teams up a sheet partway through, e.g. after 4 ends at a social

const playing = () => draw.games.filter((game) => game.team1 && game.team2);

function moveButton() {
  const games = playing();
  if (games.length < 2 || games.some((game) => game.final)) return '';
  const moved = games.filter((game) => game.moved);
  if (!moved.length) return '<button id="move-teams" class="finish-draw" type="button">Move teams</button>';
  const undoable = moved.every((game) => game.ends.length === game.moved.at);
  return undoable ? '<button id="undo-move" class="finish-draw" type="button">Undo move</button>' : '';
}

let moveChoice = { who: '', carry: '' };

function renderMoveDialog() {
  const dialog = $('#move-dialog');
  const games = playing();
  const coloured = games.every((game) => game.stone === 'red' || game.stone === 'blue');
  const whoOptions = coloured ? [['red', 'Red stones'], ['blue', 'Blue stones']] : [['top', 'Top team on each sheet'], ['bottom', 'Bottom team on each sheet']];
  if (!whoOptions.some(([value]) => value === moveChoice.who)) moveChoice.who = '';
  const counts = games.map((game) => game.ends.length);
  const uneven = counts.some((count) => count !== counts[0]);
  const slotOf = (game) => (moveChoice.who === 'bottom' ? 1 : moveChoice.who === 'top' ? 0 : game.stone === moveChoice.who ? 0 : 1);
  const preview = moveChoice.who ? games.map((game, i) => {
    const next = games[(i + 1) % games.length];
    return `<li>${esc(teamName(game, slotOf(game)))}: Sheet ${game.sheet} → Sheet ${next.sheet}</li>`;
  }).join('') : '';
  const radio = (name, value, label) => `<label class="move-option"><input type="radio" name="${name}" value="${value}" ${moveChoice[name] === value ? 'checked' : ''}> ${label}</label>`;
  const problem = uneven ? `Every sheet must have played the same number of ends first (${games.map((game) => `Sheet ${game.sheet}: ${game.ends.length}`).join(', ')}).`
    : !counts[0] ? 'Score at least one end before moving the teams.' : '';
  dialog.innerHTML = `<form method="dialog">
    <header>
      <div><h2>Move teams</h2><p>After end ${counts[0] || 0}, one team from each sheet moves up one sheet. The last sheet's goes to Sheet ${games[0].sheet}.</p></div>
      <button class="close" aria-label="Close">×</button>
    </header>
    <fieldset><legend>Which teams move?</legend>${whoOptions.map(([value, label]) => radio('who', value, label)).join('')}</fieldset>
    <fieldset><legend>Their score</legend>
      ${radio('carry', 'team', 'Moves with them. Each team keeps its own total, and the higher total on each sheet wins.')}
      ${radio('carry', 'sheet', 'Stays on the sheet. The arriving team takes over the score, and the teams on the sheet at the end get the result.')}
    </fieldset>
    ${preview ? `<ul class="move-preview">${preview}</ul>` : ''}
    ${problem ? `<p class="move-problem">${problem}</p>` : ''}
    <footer class="move-footer">
      <button type="button" class="close">Cancel</button>
      <button type="button" class="primary" data-move ${problem || !moveChoice.who || !moveChoice.carry ? 'disabled' : ''}>Move teams</button>
    </footer>
  </form>`;
  if (!dialog.open) dialog.showModal();
}

$('#move-dialog').addEventListener('change', (event) => {
  if (event.target.name in moveChoice) moveChoice[event.target.name] = event.target.value;
  renderMoveDialog();
});

$('#move-dialog').addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  event.preventDefault();
  if (button.classList.contains('close')) return $('#move-dialog').close();
  if (!('move' in button.dataset)) return;
  button.disabled = true;
  button.textContent = 'Moving…';
  try {
    const { moved } = await post('moveTeams', { drawId: draw.id, who: moveChoice.who, carry: moveChoice.carry });
    $('#move-dialog').close();
    moveChoice = { who: '', carry: '' };
    toast(`Teams moved on ${moved} sheets`);
  } catch (error) {
    toast(`Not moved: ${error.message}`);
    renderMoveDialog();
  }
});

async function undoMove() {
  if (!confirm('Undo the move? Each team goes back to the sheet it started on.')) return;
  try {
    await post('undoMove', { drawId: draw.id });
    toast('Move undone');
  } catch (error) {
    toast(`Not undone: ${error.message}`);
  }
}

const pointsGrid = (game, team) => `<div class="points" style="--team:var(--${stoneOf(game, team)})">
  ${Array.from({ length: MAX_POINTS }, (_, i) => `<button type="button" data-team="${team}" data-pts="${i + 1}">${i + 1}</button>`).join('')}
</div>`;

function renderDialog() {
  const dialog = $('#end-dialog');
  const game = draw?.games.find((g) => g.sheet === openSheet);
  if (!game) {
    if (dialog.open) dialog.close();
    return;
  }
  const index = editIndex ?? game.ends.length;
  const editing = index < game.ends.length;
  const [score1, score2] = totals(game);
  const scoringOpen = editing || !game.final;
  const lockedBefore = game.moved ? game.moved.at : 0; // ends before a move can't be changed
  const movedNote = game.moved ? `<p class="hammer-line">Teams moved after end ${game.moved.at}: ${esc(teamName(game, game.moved.slot))} arrived${game.moved.carry === 'team' ? ' with its own score' : ' and took over the score'}.</p>` : '';
  const was = editing ? describeEnd(game, game.ends[index]) : '';
  const column = (team) => `<section>
    <h3>${stoneIcon(stoneOf(game, team))} ${esc(teamName(game, team))}</h3>
    ${pointsGrid(game, team)}
  </section>`;
  const endChips = game.ends.map((end, i) => {
    const colour = end.team === null ? 'blank' : stoneOf(game, end.team);
    return `<button type="button" data-edit="${i}" ${i < lockedBefore ? 'disabled' : ''} class="chip chip-${colour}${i === index ? ' on' : ''}" aria-label="End ${i + 1}: ${esc(describeEnd(game, end))}"><small>${i + 1}</small>${end.team === null ? '–' : end.pts}</button>`;
  }).join('');

  dialog.innerHTML = `<form method="dialog">
    <header>
      <div>
        <h2>Sheet ${game.sheet} · ${editing ? `Correct end ${index + 1}` : game.final ? 'Final' : `End ${index + 1}`}</h2>
        <p>${esc(teamName(game, 0))} ${score1} – ${score2} ${esc(teamName(game, 1))}</p>
      </div>
      <button class="close" aria-label="Close">×</button>
    </header>
    ${movedNote}
    ${scoringOpen ? `
      <p class="hammer-line">${HAMMER_ICON} ${hammerAt(game, index) === null ? 'Hammer not chosen' : `${esc(teamName(game, hammerAt(game, index)))} ${editing ? 'had' : 'has'} the hammer`}${was ? ` · recorded: ${esc(was)}` : ''}</p>
      <div class="score-columns">${column(0)}${column(1)}</div>
      <button type="button" class="wide" data-blank>Blank end (nobody scored)</button>` : ''}
    ${game.ends.length ? `<div class="chips"><span>Ends so far, tap to correct:</span>${endChips}${editing ? `<button type="button" class="chip" data-edit="">Back</button>` : ''}</div>` : ''}
    <footer>
      <button type="button" data-undo ${game.ends.length > lockedBefore ? '' : 'disabled'}>Undo last end</button>
      ${game.hammer === null
        ? [0, 1].map((team) => `<button type="button" data-swap data-hammer="${team}">${esc(teamName(game, team))} has hammer</button>`).join('')
        : '<button type="button" data-swap>Swap hammer</button>'}
      <button type="button" data-final>${game.final ? 'Reopen game' : 'Finish game'}</button>
    </footer>
  </form>`;
  if (!dialog.open) dialog.showModal();
}

function describeEnd(game, end) {
  return end.team === null ? 'blank end' : `${teamName(game, end.team)} ${end.pts}`;
}

function render() {
  renderSheets();
  renderTimer();
  if (openSheet !== null) renderDialog();
}

function run(action, data) {
  post(action, data).catch((error) => {
    toast(`Not saved: ${error.message}`);
    render();
  });
}

function saveEnd(game, index, end) {
  game.ends[index] = end;
  if (end === null) game.ends.pop();
  editIndex = null;
  run('setEnd', { drawId: draw.id, sheet: game.sheet, index, end });
  if (end !== null) closeDialog(); else render();
}

function closeDialog() {
  openSheet = null;
  editIndex = null;
  $('#end-dialog').close();
  render();
}

$('#sheets').addEventListener('click', (event) => {
  if (event.target.id === 'finish-draw') return finishDraw();
  if (event.target.id === 'move-teams') return renderMoveDialog();
  if (event.target.id === 'undo-move') return undoMove();
  const card = event.target.closest('[data-sheet]');
  if (!card) return;
  openSheet = Number(card.dataset.sheet);
  editIndex = null;
  renderDialog();
});

$('#end-dialog').addEventListener('click', (event) => {
  const game = draw.games.find((g) => g.sheet === openSheet);
  const button = event.target.closest('button');
  if (!button || !game) return;
  const data = button.dataset;
  const index = editIndex ?? game.ends.length;
  if (button.classList.contains('close')) {
    event.preventDefault();
    closeDialog();
  } else if (data.pts) {
    saveEnd(game, index, { team: Number(data.team), pts: Number(data.pts) });
  } else if ('blank' in data) {
    saveEnd(game, index, { team: null, pts: 0 });
  } else if ('edit' in data) {
    editIndex = data.edit === '' ? null : Number(data.edit);
    renderDialog();
  } else if ('undo' in data) {
    if (confirm(`Remove end ${game.ends.length} from Sheet ${game.sheet}?`)) saveEnd(game, game.ends.length - 1, null);
  } else if ('swap' in data) {
    game.hammer = data.hammer ? Number(data.hammer) : game.hammer === 1 ? 0 : 1;
    run('swapHammer', { drawId: draw.id, sheet: game.sheet, hammer: game.hammer });
    render();
  } else if ('final' in data) {
    // A game finished with no ends counts as a 0-0 tie in the standings and results, so check first.
    if (!game.final && !game.ends.length
      && !confirm(`No ends have been scored on Sheet ${game.sheet}. Finish it anyway? It will count as a 0-0 tie.`)) return;
    game.final = !game.final;
    run('setFinal', { drawId: draw.id, sheet: game.sheet, final: game.final });
    render();
  }
});

$('#end-dialog').addEventListener('close', () => {
  openSheet = null;
  editIndex = null;
});

// Every game with an end scored becomes final, the timer goes back to full time, and the rink clock is cleared.
async function finishDraw() {
  if (!confirm('Finish the draw? Every game becomes final, the timer is reset and the rink clock is cleared.')) return;
  // A game with no ends counts as a 0-0 tie, so it is only finished if the scorer says so. Cancel leaves it open.
  const unplayed = draw.games.filter((game) => hasTeams(game) && !game.final && !game.ends.length).map((game) => `Sheet ${game.sheet}`);
  const list = unplayed.join(' and ').replace(/ and (?=.* and )/g, ', ');
  const finishUnplayed = unplayed.length > 0 && confirm(unplayed.length === 1
    ? `No ends have been scored on ${list}. Finish it anyway? It will count as a 0-0 tie. Cancel leaves it open.`
    : `No ends have been scored on ${list}. Finish them anyway? They will count as 0-0 ties. Cancel leaves them open.`);
  const id = draw.id;
  draw.games.forEach((game) => { if (hasTeams(game) && (game.ends.length || finishUnplayed)) game.final = true; });
  draw.startedAt = 0;
  draw.leftMs = draw.minutes * 60000;
  render();
  try {
    const { skipped } = await post('finishDraw', { id, unplayed: finishUnplayed });
    toast(skipped.length ? `Draw finished. Still open: ${skipped.map((item) => `Sheet ${item.sheet} (${item.reason})`).join(', ')}` : 'Draw finished');
  } catch (error) {
    toast(`Not saved: ${error.message}`);
  }
}

// Back to full time, stopped. The rink clock goes back to its logo too.
$('#reset-button').addEventListener('click', () => {
  if (!confirm('Reset the draw timer to full time? This also takes the draw off the rink clock.')) return;
  draw.startedAt = 0;
  draw.leftMs = draw.minutes * 60000;
  run('timer', { id: draw.id, op: 'reset' });
  render();
});

$('#timer-button').addEventListener('click', () => {
  const running = timerPhase(draw, serverNow()) === 'running';
  if (running && !confirm('Pause the draw timer?')) return;
  const now = serverNow();
  if (running) {
    draw.leftMs -= now - draw.startedAt;
    draw.startedAt = 0;
  } else {
    draw.startedAt = now;
  }
  run('timer', { id: draw.id, op: running ? 'pause' : 'start' });
  render();
});

async function start() {
  if (!configured) return notConfiguredNotice();
  await requirePin('score', 'Score entry');
  await loadLogos().catch(() => {});
  watch(
    (next) => {
      // Redrawing replaces the buttons, so only do it for a real change or a tap could be lost.
      if (JSON.stringify(next) === JSON.stringify(draw)) return;
      draw = next;
      render();
    },
    (online) => $('#offline').toggleAttribute('hidden', online),
  );
  setInterval(renderTimer, 500);
}

start();
