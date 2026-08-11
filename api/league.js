const { sql, ok, bad, manager } = require('./_lib');
const { seasonTotal } = require('./_scoring');

// GET /api/league?id=1        -> table, round-by-round card, honours board
// GET /api/league?id=1&gw=3   -> one round in detail
module.exports = async function handler(req, res) {
  try {
    const me = await manager(req);
    if (!me) return bad(res, 'Not signed in', 401);

    const leagueId = Number(req.query.id);
    if (!leagueId) return bad(res, 'Which league?');

    const league = (await sql`select * from leagues where id = ${leagueId}`)[0];
    if (!league) return bad(res, 'No such league.', 404);

    const members = await sql`
      select m.id, m.name from managers m
      join league_members lm on lm.manager_id = m.id
      where lm.league_id = ${leagueId}
      order by lm.joined_at`;

    const results = await sql`
      select gw, manager_id, fpl_points, captain_points, bench_points, subs_made,
             rank, placement_points
      from results where league_id = ${leagueId} order by gw, rank`;

    // ---- one round in detail ----
    if (req.query.gw) {
      const gw = Number(req.query.gw);
      const round = results.filter((r) => r.gw === gw);
      const names = new Map(members.map((m) => [m.id, m.name]));
      return ok(res, {
        league: { id: league.id, name: league.name },
        gw,
        rows: round.map((r) => ({ ...r, name: names.get(r.manager_id) })),
      });
    }

    // ---- season table ----
    const byManager = new Map(members.map((m) => [m.id, []]));
    for (const r of results) {
      if (byManager.has(r.manager_id)) byManager.get(r.manager_id).push(r);
    }

    const table = members
      .map((m) => {
        const rows = byManager.get(m.id) || [];
        const placements = rows.map((r) => r.placement_points);
        return {
          manager_id: m.id,
          name: m.name,
          played: rows.length,
          wins: rows.filter((r) => r.rank === 1).length,
          podiums: rows.filter((r) => r.rank <= 3).length,
          best_round: rows.reduce((max, r) => Math.max(max, r.fpl_points), 0),
          total: seasonTotal(placements, league.drop_worst),
          raw_total: placements.reduce((a, b) => a + b, 0),
          rounds: Object.fromEntries(rows.map((r) => [r.gw, { p: r.placement_points, s: r.fpl_points, r: r.rank }])),
        };
      })
      .sort((a, b) => b.total - a.total || b.wins - a.wins || b.best_round - a.best_round);

    table.forEach((row, i) => (row.position = i + 1));

    // ---- honours board: who won each week ----
    const names = new Map(members.map((m) => [m.id, m.name]));
    const honours = results
      .filter((r) => r.rank === 1)
      .map((r) => ({ gw: r.gw, name: names.get(r.manager_id), manager_id: r.manager_id, score: r.fpl_points }));

    const playedGws = [...new Set(results.map((r) => r.gw))].sort((a, b) => a - b);

    const wooden = results
      .filter((r) => r.rank === members.length && members.length > 1)
      .map((r) => ({ gw: r.gw, name: names.get(r.manager_id), manager_id: r.manager_id }));

    return ok(res, {
      league: {
        id: league.id, name: league.name, code: league.code,
        drop_worst: league.drop_worst, members: members.length,
        scoring: league.scoring, currency: league.currency,
        stake_unit: league.stake_unit,
        buy_in: Number(league.buy_in), penalty: Number(league.penalty),
        season_penalty: Number(league.season_penalty),
        has_stakes: Number(league.buy_in) > 0 || Number(league.penalty) > 0
                    || Number(league.season_penalty) > 0,
        is_admin: league.owner_id === me.id,
      },
      table, honours, wooden, gws: playedGws, me: me.id,
    });
  } catch (err) {
    return bad(res, err.message, 500);
  }
};
