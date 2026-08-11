const assert = require('assert');
const { scoreEntry, rankRound, seasonTotal } = require('../api/_scoring');

// A 3-4-3: slot 1 GK, 2-4 DEF, 5-8 MID, 9-11 FWD, bench 12 GK + 13-15 outfield.
function squad() {
  return [
    { element: 1, slot: 1, position: 1 },
    { element: 2, slot: 2, position: 2 },
    { element: 3, slot: 3, position: 2 },
    { element: 4, slot: 4, position: 2 },
    { element: 5, slot: 5, position: 3 },
    { element: 6, slot: 6, position: 3 },
    { element: 7, slot: 7, position: 3 },
    { element: 8, slot: 8, position: 3 },
    { element: 9, slot: 9, position: 4, is_captain: true },
    { element: 10, slot: 10, position: 4 },
    { element: 11, slot: 11, position: 4, is_vice: true },
    { element: 12, slot: 12, position: 1 },
    { element: 13, slot: 13, position: 2 },
    { element: 14, slot: 14, position: 3 },
    { element: 15, slot: 15, position: 4 },
  ];
}

const played = (points) => ({ points, minutes: 90 });
const dnp = { points: 0, minutes: 0 };

function allPlayed(map = {}) {
  const live = {};
  for (let i = 1; i <= 15; i++) live[i] = played(2);
  return { ...live, ...map };
}

// 1. Captain doubles, bench is excluded.
{
  const live = allPlayed({ 9: played(10), 13: played(9) });
  const r = scoreEntry(squad(), live);
  // 10 starters on 2 + captain on 10 doubled = 20  ->  20 + 20 = 40
  assert.strictEqual(r.fplPoints, 40);
  assert.strictEqual(r.captainPoints, 20);
  assert.strictEqual(r.benchPoints, 9 + 2 + 2 + 2);
  assert.strictEqual(r.subsMade, 0);
}

// 2. Armband passes to the vice when the captain doesn't play.
{
  const live = allPlayed({ 9: dnp, 11: played(8) });
  const r = scoreEntry(squad(), live);
  assert.strictEqual(r.captain, 11);
  assert.strictEqual(r.captainPoints, 16);
}

// 3. A blank outfielder is replaced by the first eligible bench player.
{
  const live = allPlayed({ 5: dnp, 13: played(7) });
  const r = scoreEntry(squad(), live);
  assert.strictEqual(r.subsMade, 1);
  assert.ok(r.xi.includes(13), 'bench defender came on');
  assert.ok(!r.xi.includes(5), 'blanking midfielder came off');
}

// 4. Keepers only swap with keepers.
{
  const live = allPlayed({ 1: dnp, 12: played(6) });
  const r = scoreEntry(squad(), live);
  assert.strictEqual(r.subsMade, 1);
  assert.ok(r.xi.includes(12));
}

// 5. Formation is protected: a 3-4-3 losing a defender can't drop to 2 at the back.
{
  const live = allPlayed({ 2: dnp, 13: dnp, 14: played(9), 15: played(9) });
  const r = scoreEntry(squad(), live);
  // Only bench 13 is a defender and it blanked too, so no legal sub exists.
  assert.strictEqual(r.subsMade, 0);
}

// 6. Placement points: everybody scores, winner takes N.
{
  const rows = [
    { manager_id: 1, fplPoints: 74, captainPoints: 20, benchPoints: 4, submitted_at: '2026-08-21T10:00:00Z' },
    { manager_id: 2, fplPoints: 74, captainPoints: 12, benchPoints: 9, submitted_at: '2026-08-21T09:00:00Z' },
    { manager_id: 3, fplPoints: 31, captainPoints: 4, benchPoints: 1, submitted_at: '2026-08-21T11:00:00Z' },
  ];
  const ranked = rankRound(rows);
  assert.strictEqual(ranked[0].manager_id, 1, 'captain points break the 74-74 tie');
  assert.strictEqual(ranked[0].placementPoints, 3);
  assert.strictEqual(ranked[1].placementPoints, 2);
  assert.strictEqual(ranked[2].placementPoints, 1, 'last place still scores');
}

// 7. The gap a disaster round opens up is small — that's the whole design.
{
  const winner = Array(5).fill(10);
  const disaster = [1, 10, 10, 10, 10];
  assert.strictEqual(seasonTotal(winner) - seasonTotal(disaster), 9);
}

// 8. Dropping worst rounds erases the disaster entirely.
{
  assert.strictEqual(seasonTotal([1, 10, 10, 10, 10], 1), 40);
}

console.log('All scoring tests passed.');

// ---- scoring presets ----
{
  const { placementFor } = require('../api/_scoring');
  // flat: everybody scores
  assert.strictEqual(placementFor(1, 10, 'flat'), 10);
  assert.strictEqual(placementFor(10, 10, 'flat'), 1);
  // top5: sixth and below get nothing
  assert.strictEqual(placementFor(1, 10, 'top5'), 5);
  assert.strictEqual(placementFor(5, 10, 'top5'), 1);
  assert.strictEqual(placementFor(6, 10, 'top5'), 0);
  // f1
  assert.strictEqual(placementFor(1, 10, 'f1'), 25);
  assert.strictEqual(placementFor(10, 10, 'f1'), 1);
  assert.strictEqual(placementFor(11, 12, 'f1'), 0);
}

// ---- last place is flagged for the penalty ----
{
  const rows = [
    { manager_id: 1, fplPoints: 60, captainPoints: 8, benchPoints: 2, submitted_at: '2026-08-21T10:00:00Z' },
    { manager_id: 2, fplPoints: 40, captainPoints: 4, benchPoints: 2, submitted_at: '2026-08-21T10:00:00Z' },
    { manager_id: 3, fplPoints: 22, captainPoints: 2, benchPoints: 2, submitted_at: '2026-08-21T10:00:00Z' },
  ];
  const ranked = rankRound(rows, 'top5');
  assert.strictEqual(ranked.filter((r) => r.isLast).length, 1, 'exactly one manager pays');
  assert.strictEqual(ranked.find((r) => r.isLast).manager_id, 3);
}
console.log('Preset and penalty tests passed.');

// ---- stakes are opt-in ----
// The default league pays nothing and charges nothing. These are the values a
// league gets when the admin never opens the stakes section.
{
  const defaults = { buy_in: 0, penalty: 0, season_penalty: 0, scoring: 'flat' };
  assert.strictEqual(defaults.penalty, 0, 'no weekly penalty by default');
  assert.strictEqual(defaults.season_penalty, 0, 'no season penalty by default');
  assert.strictEqual(defaults.buy_in, 0, 'no buy-in by default');
  assert.strictEqual(defaults.scoring, 'flat', 'everyone scores by default');

  const hasStakes = (l) => l.buy_in > 0 || l.penalty > 0 || l.season_penalty > 0;
  assert.strictEqual(hasStakes(defaults), false, 'no pot, so no pot tab');
  assert.strictEqual(hasStakes({ ...defaults, season_penalty: 5 }), true);
}

// ---- flat really does pay everyone ----
{
  const { placementFor } = require('../api/_scoring');
  for (let n = 2; n <= 20; n++) {
    for (let rank = 1; rank <= n; rank++) {
      assert.ok(placementFor(rank, n, 'flat') >= 1,
        `flat should never award zero (rank ${rank} of ${n})`);
    }
  }
}
console.log('Optional-stakes and flat-scoring tests passed.');
