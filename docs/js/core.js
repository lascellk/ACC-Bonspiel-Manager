// Curling rules and timer maths, shared by every page. No DOM here.

export const MAX_POINTS = 8;
// The same game types as the rink Draw Clock (PRESETS in its Code.gs). Anything else is Custom.
export const GAME_TYPES = [
  { id: 'ends8', label: '8-End Draw', ends: 8, minutes: 95 },
  { id: 'ends6', label: '6-End Draw', ends: 6, minutes: 65 },
  { id: 'md', label: 'Mixed Doubles', ends: 8, minutes: 90 },
];
export function gameTypeOf(ends, minutes) {
  const type = GAME_TYPES.find((item) => item.ends === Number(ends) && item.minutes === Number(minutes));
  return type ? type.id : 'custom';
}
export const WARNING_MS = 15 * 60000; // timer turns yellow, silently, like the rink TV

export const otherTeam = (team) => (team === 0 ? 1 : 0);

// The team that scores gives up the hammer. A blank end keeps it where it was. Null until it is known.
export function hammerAt(game, endIndex) {
  let hammer = game.hammer;
  game.ends.slice(0, endIndex).forEach((end) => {
    if (end.team !== null) hammer = otherTeam(end.team);
  });
  return hammer;
}

export const currentHammer = (game) => hammerAt(game, game.ends.length);

// When teams move up a sheet partway through (game.moved), a team that keeps its own score brings the points it
// scored before the move (moved.lines). Otherwise the arriving team takes over the score already on the sheet.
const carried = (game, index) => Boolean(game.moved?.lines) && index < game.moved.at;

// The points this team scored in each end so far, 0 where it didn't score.
export function teamEnds(game, team) {
  return game.ends.map((end, index) => {
    if (carried(game, index)) return Number(game.moved.lines[team]?.[index]) || 0;
    return end && end.team === team ? end.pts : 0;
  });
}

export function totals(game) {
  return [0, 1].map((team) => teamEnds(game, team).reduce((sum, pts) => sum + pts, 0));
}

// True for a line score cell that the team now on the sheet didn't play itself (before the move, in the slot that changed).
export const beforeMove = (game, team, index) => Boolean(game.moved) && game.moved.slot === team && index < game.moved.at;

export const stoneOf = (game, team) => {
  if (game.stone !== 'red' && game.stone !== 'blue') return 'none';
  const other = game.stone === 'red' ? 'blue' : 'red';
  return team === 0 ? game.stone : other;
};

export const teamName = (game, team) => (team === 0 ? game.team1 : game.team2) || `Team ${team + 1}`;
export const teamLogo = (game, team) => (team === 0 ? game.logo1 : game.logo2);
export const hasTeams = (game) => Boolean(game.team1 || game.team2);

// The wheels for choosing hammer and colour. The slice a wheel stops on is the team it picks, and the colour that team gets.
export function wheelSlices(useColour) {
  const pairs = [[0, 'red'], [1, 'blue'], [1, 'red'], [0, 'blue']];
  const slices = [...pairs, ...pairs];
  return slices.map(([team, colour], index) => (useColour ? { team, colour } : { team: index % 2, colour: '' }));
}

// Degrees to turn a wheel so the slice for this result sits under the pointer at the top.
export function wheelStop(slices, game, round) {
  const matches = slices.flatMap((slice, index) => (slice.team === game.pick && slice.colour === game.colour ? [index] : []));
  const index = matches[(round + game.sheet) % matches.length];
  return 360 - ((index + 0.5) * 360) / slices.length;
}

export const wheelSeconds = (sheet) => 5 + sheet;

export function spinResult(spin, game) {
  const name = teamName(game, game.pick);
  return [spin.hammer && `${name} has the hammer`, spin.colour && `${name} is ${game.colour}`].filter(Boolean).join(' · ');
}

export const drawTitle = (draw) => (draw.bonspielName ? `${draw.bonspielName} · ${draw.name}` : draw.name);

// Extra ends widen the line score past the scheduled number.
export function endColumns(draw) {
  const longest = Math.max(0, ...draw.games.map((game) => game.ends.length + (game.final ? 0 : 1)));
  return Math.max(draw.ends, longest);
}

export const timeLeft = (draw, now) =>
  draw.startedAt > 0 ? draw.leftMs - (now - draw.startedAt) : draw.leftMs;

export function timerPhase(draw, now) {
  if (timeLeft(draw, now) <= 0) return 'expired';
  if (draw.startedAt > 0) return 'running';
  return draw.leftMs === draw.minutes * 60000 ? 'ready' : 'paused';
}

export function formatClock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
