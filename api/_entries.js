const { sql } = require('./_lib');
const { isValidXI } = require('./_scoring');

const BUDGET = 1000; // tenths of a million — 100.0m, same as FPL
const SQUAD = { 1: 2, 2: 5, 3: 5, 4: 3 }; // GK, DEF, MID, FWD
const MAX_PER_CLUB = 3;

/**
 * Check a submitted squad. Returns null if fine, or a message to show the user.
 * Messages are written for the person picking the team, not for a log file.
 */
function validateSquad(picks, players) {
  if (!Array.isArray(picks) || picks.length !== 15) return 'Pick 15 players.';

  const byId = new Map(players.map((p) => [p.id, p]));
  const seen = new Set();
  const club = {};
  const squad = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let cost = 0;

  for (const pick of picks) {
    const p = byId.get(pick.element);
    if (!p) return 'One of those players is no longer in the game.';
    if (seen.has(p.id)) return `${p.web_name} is in your squad twice.`;
    seen.add(p.id);
    squad[p.position]++;
    club[p.club_id] = (club[p.club_id] || 0) + 1;
    cost += p.now_cost;
    if (!pick.slot || pick.slot < 1 || pick.slot > 15) return 'Every player needs a squad slot.';
  }

  for (const [pos, need] of Object.entries(SQUAD)) {
    if (squad[pos] !== need) return 'Squad must be 2 keepers, 5 defenders, 5 midfielders, 3 forwards.';
  }
  for (const n of Object.values(club)) {
    if (n > MAX_PER_CLUB) return `No more than ${MAX_PER_CLUB} players from one club.`;
  }
  if (cost > BUDGET) return `You are ${((cost - BUDGET) / 10).toFixed(1)}m over budget.`;

  const slots = new Set(picks.map((p) => p.slot));
  if (slots.size !== 15) return 'Two players are in the same slot.';

  const xi = picks
    .filter((p) => p.slot <= 11)
    .map((p) => ({ ...p, position: byId.get(p.element).position }));
  if (!isValidXI(xi)) return 'That formation is not allowed — 1 keeper, at least 3 at the back and 1 up front.';

  const bench = picks.filter((p) => p.slot > 11).map((p) => byId.get(p.element));
  if (bench[0] && bench.find((b) => b.position === 1) && byId.get(picks.find((p) => p.slot === 12).element).position !== 1) {
    return 'Your reserve keeper goes in the first bench slot.';
  }

  if (picks.filter((p) => p.is_captain).length !== 1) return 'Pick exactly one captain.';
  if (picks.filter((p) => p.is_vice).length !== 1) return 'Pick exactly one vice-captain.';
  const cap = picks.find((p) => p.is_captain);
  const vice = picks.find((p) => p.is_vice);
  if (cap.element === vice.element) return 'Captain and vice-captain have to be different players.';
  if (cap.slot > 11 || vice.slot > 11) return 'Captain and vice-captain have to start.';

  return null;
}

/**
 * Nobody gets a zero for forgetting. If a manager has no team for a round,
 * last round's team is carried over automatically.
 */
async function autoRoll(leagueId, gw) {
  const missing = await sql`
    select lm.manager_id
    from league_members lm
    where lm.league_id = ${leagueId}
      and not exists (
        select 1 from entries e
        where e.league_id = ${leagueId} and e.manager_id = lm.manager_id and e.gw = ${gw}
      )`;

  let rolled = 0;
  for (const m of missing) {
    const prev = await sql`
      select picks, cost from entries
      where league_id = ${leagueId} and manager_id = ${m.manager_id} and gw < ${gw}
      order by gw desc limit 1`;
    if (!prev[0]) continue; // never submitted anything — nothing to carry
    await sql`
      insert into entries (league_id, manager_id, gw, picks, cost, auto_rolled)
      values (${leagueId}, ${m.manager_id}, ${gw}, ${JSON.stringify(prev[0].picks)}, ${prev[0].cost}, true)
      on conflict (league_id, manager_id, gw) do nothing`;
    rolled++;
  }
  return rolled;
}

module.exports = { validateSquad, autoRoll, BUDGET, SQUAD, MAX_PER_CLUB };
