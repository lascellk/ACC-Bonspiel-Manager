import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBackend } from '../dev/gas-fake.js';
import { totals, teamEnds } from '../docs/js/core.js';
import { standings, DEFAULT_SETTINGS } from '../docs/js/bonspiel.js';

// Sheet n: An (red) v Bn (blue). Sheets 1-3 only, so the last sheet's team goes back to Sheet 1.
const games = [1, 2, 3, 4].map((sheet) => (sheet < 4
  ? { sheet, team1: `A${sheet}`, team2: `B${sheet}`, logo1: '', logo2: '', stone: 'red', hammer: 0 }
  : { sheet }));
const admin = (api, body) => api.post({ pin: '1234', ...body });
const scorer = (api, body) => api.post({ pin: '0000', ...body });

// Four ends on each sheet: An scores sheet+0 in end 1, Bn scores 1 in end 2, then two blanks.
function played() {
  const api = loadBackend();
  const { id } = admin(api, { action: 'saveDraw', draw: { name: 'Social', minutes: 95, ends: 8, games } });
  [1, 2, 3].forEach((sheet) => {
    const set = (index, end) => assert.equal(scorer(api, { action: 'setEnd', drawId: id, sheet, index, end }).ok, true);
    set(0, { team: 0, pts: sheet });
    set(1, { team: 1, pts: 1 });
    set(2, { team: null, pts: 0 });
    set(3, { team: null, pts: 0 });
  });
  const draw = () => api.get().draw;
  const sheet = (n) => draw().games.find((game) => game.sheet === n);
  return { api, id, draw, sheet };
}

test('red teams move up a sheet and keep their own score', () => {
  const { api, id, sheet } = played();
  const out = scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'team' });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual([1, 2, 3].map((n) => [sheet(n).team1, sheet(n).team2]), [['A3', 'B1'], ['A1', 'B2'], ['A2', 'B3']]);
  assert.deepEqual(totals(sheet(1)), [3, 1]); // A3 brought 3, B1 kept 1
  assert.deepEqual(totals(sheet(2)), [1, 1]);
  assert.equal(sheet(4).team1, '');
  // Scoring carries on from end 5, and the earlier ends are locked.
  assert.equal(scorer(api, { action: 'setEnd', drawId: id, sheet: 1, index: 4, end: { team: 1, pts: 4 } }).ok, true);
  assert.deepEqual(totals(sheet(1)), [3, 5]);
  assert.deepEqual(teamEnds(sheet(1), 0), [3, 0, 0, 0, 0]);
  assert.match(scorer(api, { action: 'setEnd', drawId: id, sheet: 1, index: 2, end: { team: 0, pts: 1 } }).error, /before the teams moved/);
  assert.match(scorer(api, { action: 'setEnd', drawId: id, sheet: 2, index: 3, end: null }).error, /before the teams moved/);
});

test('with the score staying on the sheet, the arriving team takes it over', () => {
  const { api, id, sheet } = played();
  assert.equal(scorer(api, { action: 'moveTeams', drawId: id, who: 'blue', carry: 'sheet' }).ok, true);
  assert.deepEqual([1, 2, 3].map((n) => [sheet(n).team1, sheet(n).team2]), [['A1', 'B3'], ['A2', 'B1'], ['A3', 'B2']]);
  assert.deepEqual(totals(sheet(1)), [1, 1]); // the sheet's own score
  assert.equal(sheet(1).moved.slot, 1);
  assert.equal(sheet(1).moved.from.team, 'B1');
});

test('top or bottom teams move when the sheets have no colours, and a colour is refused', () => {
  const api = loadBackend();
  const plain = games.map((game) => ({ ...game, stone: '' }));
  const { id } = admin(api, { action: 'saveDraw', draw: { name: 'Social', minutes: 95, ends: 8, games: plain } });
  [1, 2, 3].forEach((sheet) => scorer(api, { action: 'setEnd', drawId: id, sheet, index: 0, end: { team: 0, pts: 1 } }));
  assert.match(scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'team' }).error, /no stone colours/);
  assert.equal(scorer(api, { action: 'moveTeams', drawId: id, who: 'bottom', carry: 'team' }).ok, true);
  assert.equal(api.get().draw.games[0].team2, 'B3');
});

test('a move needs the same ends on every sheet, a choice, and only happens once', () => {
  const { api, id } = played();
  assert.match(scorer(api, { action: 'moveTeams', drawId: id, who: 'red' }).error, /score moves/);
  assert.match(scorer(api, { action: 'moveTeams', drawId: id, who: 'green', carry: 'team' }).error, /which teams/);
  scorer(api, { action: 'setEnd', drawId: id, sheet: 2, index: 4, end: { team: 0, pts: 1 } });
  assert.match(scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'team' }).error, /same number of ends/);
  scorer(api, { action: 'setEnd', drawId: id, sheet: 2, index: 4, end: null });
  assert.equal(scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'team' }).ok, true);
  assert.match(scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'team' }).error, /already moved/);
});

test('undo puts the teams back until an end is scored after the move', () => {
  const { api, id, sheet } = played();
  scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'team' });
  assert.equal(scorer(api, { action: 'undoMove', drawId: id }).ok, true);
  assert.equal(sheet(1).team1, 'A1');
  assert.equal(sheet(1).moved, null);
  assert.deepEqual(totals(sheet(1)), [1, 1]);
  scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'team' });
  scorer(api, { action: 'setEnd', drawId: id, sheet: 1, index: 4, end: { team: 1, pts: 2 } });
  assert.match(scorer(api, { action: 'undoMove', drawId: id }).error, /scored an end since/);
});

test('resetting an ad-hoc draw puts moved teams back', () => {
  const { api, id, sheet } = played();
  scorer(api, { action: 'moveTeams', drawId: id, who: 'red', carry: 'sheet' });
  assert.equal(admin(api, { action: 'resetDrawResults', id }).ok, true);
  assert.equal(sheet(1).team1, 'A1');
  assert.equal(sheet(1).moved, null);
});

test('standings count a carried score and the ends a team won on its first sheet', () => {
  const settings = { ...DEFAULT_SETTINGS, trackEnds: true, pointsPerEnd: 2, scorePoints: true, pointsPerScore: 1, pointsWin: 5, pointsTie: 2 };
  const teams = [{ id: 'x' }, { id: 'y' }];
  // x arrived on this sheet with 3 points from end 1 elsewhere; y scored 1 here in end 2. Then y scores 1 in end 5.
  const game = {
    team1Id: 'x', team2Id: 'y', phase: 'pool', final: true, hammer: 0,
    ends: [{ team: 0, pts: 2 }, { team: 1, pts: 1 }, { team: null, pts: 0 }, { team: null, pts: 0 }, { team: 1, pts: 1 }],
    moved: { at: 4, slot: 0, carry: 'team', lines: [[3, 0, 0, 0], [0, 1, 0, 0]] },
  };
  const rows = standings(teams, [game], settings);
  const x = rows.find((row) => row.team.id === 'x');
  const y = rows.find((row) => row.team.id === 'y');
  assert.equal(x.won, 1);
  assert.equal(x.endsWon, 1);
  assert.equal(x.points, 5 + 2 + 3);
  assert.equal(y.endsWon, 2);
  assert.equal(y.points, 0 + 4 + 2);
});
