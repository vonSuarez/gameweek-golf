// What does a season actually feel like? Simulates a 10-manager league where
// skill varies, and compares the shape of this game against classic FPL.
const { rankRound, seasonTotal } = require('../api/_scoring');

const MANAGERS = 10;
const ROUNDS = 38;
const DROP_WORST = 12; // best 26 of 38

// Each manager has a true skill level; a round score is skill + a lot of noise.
// Real FPL round scores sit around 50 with a fat spread, and luck dominates
// any single week — that's the assumption baked in here.
const skill = Array.from({ length: MANAGERS }, (_, i) => 46 + i * 1.6);
const noise = () => (Math.random() + Math.random() + Math.random() - 1.5) * 22;

const placements = Array.from({ length: MANAGERS }, () => []);
const rawTotals = Array(MANAGERS).fill(0);
const wins = Array(MANAGERS).fill(0);

for (let gw = 1; gw <= ROUNDS; gw++) {
  const rows = skill.map((s, i) => {
    const score = Math.max(5, Math.round(s + noise()));
    rawTotals[i] += score;
    return {
      manager_id: i,
      fplPoints: score,
      captainPoints: Math.round(Math.random() * 20),
      benchPoints: Math.round(Math.random() * 10),
      submitted_at: new Date(Date.now() + i).toISOString(),
    };
  });
  const ranked = rankRound(rows);
  for (const r of ranked) placements[r.manager_id].push(r.placementPoints);
  wins[ranked[0].manager_id]++;
}

const totals = placements.map((p) => seasonTotal(p, DROP_WORST));
const order = totals.map((t, i) => ({ i, t, wins: wins[i], raw: rawTotals[i] }))
  .sort((a, b) => b.t - a.t);

console.log('Season shape — 10 managers, 38 rounds, best 26 count\n');
console.log('pos  skill#  points  wins  raw FPL total');
order.forEach((r, i) => {
  console.log(
    String(i + 1).padStart(3),
    String(r.i + 1).padStart(6),
    String(r.t).padStart(7),
    String(r.wins).padStart(5),
    String(r.raw).padStart(14)
  );
});

const spread = order[0].t - order[order.length - 1].t;
const rawSpread = Math.max(...rawTotals) - Math.min(...rawTotals);
const differentWinners = wins.filter((w) => w > 0).length;

console.log(`\nLeader to last, this game:   ${spread} points`);
console.log(`Leader to last, raw FPL:     ${rawSpread} points`);
console.log(`Managers who won at least one week: ${differentWinners} of ${MANAGERS}`);
console.log(`Weeks won by the eventual champion: ${order[0].wins} of ${ROUNDS}`);
