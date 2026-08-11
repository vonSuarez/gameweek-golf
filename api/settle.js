const { sql, ok, bad, requireSecret } = require('./_lib');
const { scoreEntry, rankRound, seasonTotal } = require('./_scoring');
const { autoRoll } = require('./_entries');

// Closes a round: carries over any missing teams, scores everyone, ranks them
// and writes the placement points. Safe to re-run — it overwrites.
//
//   /api/settle?secret=...          -> settles every finished, checked round
//   /api/settle?secret=...&gw=3     -> settles round 3
//   /api/settle?secret=...&gw=3&provisional=1  -> live table mid-round
module.exports = async function handler(req, res) {
  if (!requireSecret(req)) return bad(res, 'Bad or missing sync secret', 401);

  try {
    const provisional = req.query.provisional === '1';
    let gws;

    if (req.query.gw) {
      gws = [Number(req.query.gw)];
    } else {
      const rows = await sql`
        select id from gameweeks
        where finished = true and data_checked = true
          and id not in (select distinct gw from results)
        order by id`;
      gws = rows.map((r) => r.id);
    }

    const report = [];

    for (const gw of gws) {
      const live = {};
      const lp = await sql`select element, points, minutes from live_points where gw = ${gw}`;
      for (const row of lp) live[row.element] = { points: row.points, minutes: row.minutes };

      const leagues = await sql`
        select id, scoring, penalty, season_penalty, drop_worst from leagues`;

      for (const league of leagues) {
        if (!provisional) await autoRoll(league.id, gw);

        const entries = await sql`
          select e.manager_id, e.picks, e.submitted_at
          from entries e where e.league_id = ${league.id} and e.gw = ${gw}`;
        if (!entries.length) continue;

        const players = await sql`select id, position from players`;
        const posOf = new Map(players.map((p) => [p.id, p.position]));

        const scored = entries.map((e) => {
          const picks = e.picks.map((p) => ({ ...p, position: posOf.get(p.element) }));
          const s = scoreEntry(picks, live);
          return {
            manager_id: e.manager_id,
            submitted_at: e.submitted_at,
            fplPoints: s.fplPoints,
            captainPoints: s.captainPoints,
            benchPoints: s.benchPoints,
            subsMade: s.subsMade,
          };
        });

        const ranked = rankRound(scored, league.scoring);

        for (const r of ranked) {
          await sql`
            insert into results (league_id, gw, manager_id, fpl_points, captain_points,
                                 bench_points, subs_made, rank, placement_points)
            values (${league.id}, ${gw}, ${r.manager_id}, ${r.fplPoints}, ${r.captainPoints},
                    ${r.benchPoints}, ${r.subsMade}, ${r.rank}, ${r.placementPoints})
            on conflict (league_id, gw, manager_id) do update set
              fpl_points = excluded.fpl_points, captain_points = excluded.captain_points,
              bench_points = excluded.bench_points, subs_made = excluded.subs_made,
              rank = excluded.rank, placement_points = excluded.placement_points,
              settled_at = now()`;
        }

        // The pot only moves on a final result. A provisional table mid-round
        // must never charge anybody — the last-place slot changes all weekend.
        const loser = ranked.find((r) => r.isLast);
        if (!provisional && loser && Number(league.penalty) > 0) {
          await sql`
            insert into ledger (league_id, manager_id, gw, kind, amount, note)
            values (${league.id}, ${loser.manager_id}, ${gw}, 'penalty', ${league.penalty},
                    ${'Last place in gameweek ' + gw})
            on conflict do nothing`;
        }

        report.push({
          league: league.id, gw,
          managers: ranked.length,
          winner: ranked[0].manager_id,
          last: loser ? loser.manager_id : null,
        });

        if (!provisional && Number(league.season_penalty) > 0) {
          const charged = await chargeSeasonPenalty(league);
          if (charged) report.push({ league: league.id, season_penalty: charged });
        }
      }
    }

    return ok(res, { settled: report, provisional });
  } catch (err) {
    return bad(res, err.message, 500);
  }
};

/**
 * Charge whoever finishes bottom of the season table — but only once every
 * gameweek is played and settled, and only if the league opted in.
 */
async function chargeSeasonPenalty(league) {
  const remaining = await sql`
    select count(*)::int as n from gameweeks
    where not (finished = true and data_checked = true)`;
  if (remaining[0].n > 0) return null;

  const unsettled = await sql`
    select count(*)::int as n from gameweeks g
    where not exists (select 1 from results r where r.gw = g.id and r.league_id = ${league.id})`;
  if (unsettled[0].n > 0) return null;

  const rows = await sql`
    select manager_id, placement_points from results where league_id = ${league.id}`;
  if (!rows.length) return null;

  const byManager = new Map();
  for (const r of rows) {
    if (!byManager.has(r.manager_id)) byManager.set(r.manager_id, []);
    byManager.get(r.manager_id).push(r.placement_points);
  }

  const totals = [...byManager.entries()]
    .map(([manager_id, points]) => ({ manager_id, total: seasonTotal(points, league.drop_worst) }))
    .sort((a, b) => a.total - b.total);

  if (totals.length < 2) return null;
  const bottom = totals[0];

  // A tie for the wooden spoon means nobody pays. Better to let it go than to
  // charge someone on a coin flip.
  if (totals[1].total === bottom.total) return null;

  await sql`
    insert into ledger (league_id, manager_id, gw, kind, amount, note)
    values (${league.id}, ${bottom.manager_id}, null, 'season_penalty',
            ${league.season_penalty}, 'Bottom of the season table')
    on conflict do nothing`;

  return bottom.manager_id;
}
