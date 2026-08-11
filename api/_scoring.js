// Pure scoring logic. No DB, no network — so it can be unit tested.
//
// A round is scored exactly like FPL: 11 starters, captain doubled, auto-subs
// from the bench. The raw round score (e.g. 74) decides the order inside the
// round and is then thrown away. Only the placement points carry forward.

const GK = 1, DEF = 2, MID = 3, FWD = 4;

// FPL formation rules for the starting XI.
const MIN = { [GK]: 1, [DEF]: 3, [MID]: 2, [FWD]: 1 };
const MAX = { [GK]: 1, [DEF]: 5, [MID]: 5, [FWD]: 3 };

function countPositions(players) {
  const c = { [GK]: 0, [DEF]: 0, [MID]: 0, [FWD]: 0 };
  for (const p of players) c[p.position]++;
  return c;
}

function isValidXI(players) {
  if (players.length !== 11) return false;
  const c = countPositions(players);
  for (const pos of [GK, DEF, MID, FWD]) {
    if (c[pos] < MIN[pos] || c[pos] > MAX[pos]) return false;
  }
  return true;
}

/**
 * Score one entry for one round.
 *
 * @param {Array} picks   [{ element, slot, is_captain, is_vice, position }]
 *                        slots 1-11 = starting XI, 12-15 = bench in order
 *                        (slot 12 is the reserve keeper, by convention)
 * @param {Object} live   { [element]: { points, minutes } }
 * @returns {Object} { fplPoints, captainPoints, benchPoints, subsMade, xi, bench, captain }
 */
function scoreEntry(picks, live) {
  const stat = (el) => live[el] || { points: 0, minutes: 0 };

  const sorted = [...picks].sort((a, b) => a.slot - b.slot);
  let xi = sorted.filter((p) => p.slot <= 11);
  let bench = sorted.filter((p) => p.slot > 11);

  // ---- auto-subs ----
  let subsMade = 0;
  const blanked = xi.filter((p) => stat(p.element).minutes === 0);

  for (const out of blanked) {
    const candidates = bench.filter((b) => stat(b.element).minutes > 0);
    for (const inn of candidates) {
      // A keeper can only be replaced by a keeper, and vice versa.
      if ((out.position === GK) !== (inn.position === GK)) continue;

      const trial = xi.map((p) => (p.element === out.element ? inn : p));
      if (!isValidXI(trial)) continue;

      xi = trial;
      bench = bench.map((b) => (b.element === inn.element ? out : b));
      subsMade++;
      break;
    }
  }

  // ---- captain ----
  let captain = xi.find((p) => p.is_captain) || picks.find((p) => p.is_captain);
  const vice = xi.find((p) => p.is_vice) || picks.find((p) => p.is_vice);

  // Armband passes to the vice if the captain did not play, or was auto-subbed out.
  const captainStarted = captain && xi.some((p) => p.element === captain.element);
  if (!captainStarted || stat(captain.element).minutes === 0) {
    if (vice && xi.some((p) => p.element === vice.element) && stat(vice.element).minutes > 0) {
      captain = vice;
    }
  }

  // ---- totals ----
  let fplPoints = 0;
  let captainPoints = 0;
  for (const p of xi) {
    const pts = stat(p.element).points;
    const isCap = captain && p.element === captain.element;
    fplPoints += isCap ? pts * 2 : pts;
    if (isCap) captainPoints = pts * 2;
  }

  const benchPoints = bench.reduce((sum, p) => sum + stat(p.element).points, 0);

  return {
    fplPoints,
    captainPoints,
    benchPoints,
    subsMade,
    xi: xi.map((p) => p.element),
    bench: bench.map((p) => p.element),
    captain: captain ? captain.element : null,
  };
}

/**
 * How a round's ranking turns into league points. Set per league.
 *
 *  flat  – winner takes N, last place takes 1. Everybody scores something, so
 *          a bad round costs you N-1 points instead of sixty. This is the
 *          setting the game was designed around.
 *  top5  – 5-4-3-2-1, nothing from 6th down. Tighter at the top, but in a
 *          10-manager league half the table scores zero most weeks.
 *  f1    – 25-18-15-12-10-8-6-4-2-1. Rewards winning hard while still paying
 *          everyone in a 10-manager league.
 */
const PRESETS = {
  top5: [5, 4, 3, 2, 1],
  f1: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
};

function placementFor(rank, n, preset = 'flat') {
  if (preset === 'flat' || !PRESETS[preset]) return n - rank + 1;
  return PRESETS[preset][rank - 1] || 0;
}

/**
 * Turn a round's scores into placement points.
 *
 * Ties are broken by captain points, then bench points, then whoever submitted
 * their team first. That keeps "winner of the week" a single person — and it
 * matters even more when last place carries a penalty.
 *
 * @param {Array} rows [{ manager_id, fplPoints, captainPoints, benchPoints, submitted_at }]
 * @param {string} preset  'flat' | 'top5' | 'f1'
 * @returns {Array} same rows with { rank, placementPoints, isLast }
 */
function rankRound(rows, preset = 'flat') {
  const n = rows.length;
  const ordered = [...rows].sort(
    (a, b) =>
      b.fplPoints - a.fplPoints ||
      b.captainPoints - a.captainPoints ||
      b.benchPoints - a.benchPoints ||
      new Date(a.submitted_at) - new Date(b.submitted_at) ||
      a.manager_id - b.manager_id
  );

  return ordered.map((row, i) => ({
    ...row,
    rank: i + 1,
    placementPoints: placementFor(i + 1, n, preset),
    isLast: i === n - 1 && n > 1,
  }));
}

/**
 * Season total. If the league drops its worst rounds, they are dropped here —
 * a bad November stops existing rather than being forgiven.
 *
 * @param {Array} placements  placement points, one per settled round
 * @param {number} dropWorst  how many of the worst rounds to ignore
 */
function seasonTotal(placements, dropWorst = 0) {
  if (!dropWorst || placements.length <= dropWorst) {
    return placements.reduce((a, b) => a + b, 0);
  }
  const kept = [...placements].sort((a, b) => b - a).slice(0, placements.length - dropWorst);
  return kept.reduce((a, b) => a + b, 0);
}

module.exports = {
  scoreEntry, rankRound, seasonTotal, placementFor, PRESETS,
  isValidXI, countPositions, GK, DEF, MID, FWD,
};
