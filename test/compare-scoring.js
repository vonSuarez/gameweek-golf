// The one real disagreement in the two specs: does everybody score every week,
// or only the top five? This runs the same 38 seasons under both and reports
// what it does to the people the game is trying to keep.
const { rankRound, seasonTotal } = require('../api/_scoring');

const MANAGERS = 10;
const ROUNDS = 38;
const SEASONS = 200;

const skill = Array.from({ length: MANAGERS }, (_, i) => 46 + i * 1.6);
const noise = () => (Math.random() + Math.random() + Math.random() - 1.5) * 22;

function season(preset) {
  const placements = Array.from({ length: MANAGERS }, () => []);
  const scoringWeeks = Array(MANAGERS).fill(0);
  const wins = Array(MANAGERS).fill(0);

  for (let gw = 1; gw <= ROUNDS; gw++) {
    const rows = skill.map((s, i) => ({
      manager_id: i,
      fplPoints: Math.max(5, Math.round(s + noise())),
      captainPoints: Math.round(Math.random() * 20),
      benchPoints: Math.round(Math.random() * 10),
      submitted_at: new Date(Date.now() + i).toISOString(),
    }));
    for (const r of rankRound(rows, preset)) {
      placements[r.manager_id].push(r.placementPoints);
      if (r.placementPoints > 0) scoringWeeks[r.manager_id]++;
      if (r.rank === 1) wins[r.manager_id]++;
    }
  }

  const totals = placements.map((p) => seasonTotal(p));
  return { totals, scoringWeeks, wins };
}

function run(preset) {
  let blankWeeksBottomHalf = 0;
  let deadSeasons = 0;          // a manager who scored in under 5 of 38 weeks
  let titleSpread = 0;
  let leaderStillCatchable = 0; // gap after 30 rounds smaller than what's left to play

  for (let s = 0; s < SEASONS; s++) {
    const { totals, scoringWeeks } = season(preset);
    const sorted = [...totals].sort((a, b) => b - a);
    titleSpread += sorted[0] - sorted[sorted.length - 1];

    const order = totals.map((t, i) => ({ t, i })).sort((a, b) => b.t - a.t);
    for (const { i } of order.slice(5)) {
      blankWeeksBottomHalf += ROUNDS - scoringWeeks[i];
      if (scoringWeeks[i] < 5) deadSeasons++;
    }

    const maxLeft = preset === 'top5' ? 5 * 8 : MANAGERS * 8;
    if (sorted[0] - sorted[3] < maxLeft) leaderStillCatchable++;
  }

  return {
    preset,
    blankPerBottomManager: (blankWeeksBottomHalf / (SEASONS * 5)).toFixed(1),
    deadSeasons,
    titleSpread: (titleSpread / SEASONS).toFixed(0),
    catchable: ((leaderStillCatchable / SEASONS) * 100).toFixed(0) + '%',
  };
}

const results = [run('flat'), run('top5'), run('f1')];

console.log(`${SEASONS} simulated seasons, 10 managers, 38 rounds\n`);
console.log('preset  blank weeks   seasons with     leader-to-last   4th can still');
console.log('        per bottom-   almost nothing   spread           catch 1st with');
console.log('        half manager  scored                            8 rounds left');
console.log('-'.repeat(74));
for (const r of results) {
  console.log(
    r.preset.padEnd(8),
    r.blankPerBottomManager.padStart(9),
    String(r.deadSeasons).padStart(15),
    r.titleSpread.padStart(16),
    r.catchable.padStart(16)
  );
}
console.log(`
"Blank weeks" is the number of gameweeks out of 38 where a bottom-half manager
opens the app and sees a zero next to their name.`);
